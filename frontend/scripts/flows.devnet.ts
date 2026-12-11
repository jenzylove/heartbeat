// Every transaction the app sends, run headless against a local Yaci devnet
// with a deployment and a running bot, through the same lib/ code the pages
// call. Run it with `just -f frontend/Justfile flows` (see the README there):
//
//   1. Pay me every 2 minutes: three releases arrive without signing again.
//   2. Cheat test: both cheats are refused, with the page's plain sentences.
//   3. A vesting job in turns mode, run by the operator on turn.
//   4. Five jobs due together are run in one grouped transaction, and the
//      network page's history shows the group and its cost per job.
//   5. A settings apply job and the three DAO step jobs, run by the bot.
//   6. Top up and cancel from My jobs.
//
// Needs: INDEXER_URL and YACI_ADMIN_URL, deployments/devnet.json from
// `just bot deploy`, and `just bot` running against the same devnet.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { MeshWallet, resolveScriptHash } from "@meshsdk/core";
import type { Deployment } from "heartbeat-off-chain";

import { connectDevnet } from "../../off-chain/src/devnet.js";
import { setupDaoProposal, setupRosterChange } from "../../off-chain/src/fixtures.devnet.js";
import {
  budgetFor,
  cancel,
  chainNow,
  cheatKeepMoney,
  cheatRunEarly,
  createDaoJobs,
  createPayMe,
  createSettingsJob,
  createVestingJob,
  FORWARDER_REFUSAL,
  PAY_ME,
  topUp,
} from "../src/lib/actions.js";
import { connectChain } from "../src/lib/chain.js";
import { plainError } from "../src/lib/errors.js";
import { ada, LOVELACE } from "../src/lib/format.js";
import { readHistory } from "../src/lib/history.js";
import { describeJobs, findJob, ownedBy, readJobs } from "../src/lib/jobs.js";
import { testWalletFrom } from "../src/lib/wallet.js";

const indexer = process.env.INDEXER_URL ?? "";
const admin = process.env.YACI_ADMIN_URL ?? "http://localhost:10000";
if (!indexer) throw new Error("Set INDEXER_URL to a running Yaci devnet.");

const deployment = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../deployments/devnet.json"), "utf8"),
) as Deployment;

let failures = 0;
const ok = (what: string) => console.log(`ok    ${what}`);
const fail = (what: string) => {
  failures += 1;
  console.log(`FAIL  ${what}`);
};
const check = (cond: boolean, what: string) => (cond ? ok(what) : fail(what));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor<T>(what: string, read: () => Promise<T>, done: (v: T) => boolean, timeoutMs: number): Promise<T | null> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const v = await read();
      if (done(v)) return v;
    } catch {
      // Try again.
    }
    await sleep(4_000);
  }
  fail(`${what} (timed out)`);
  return null;
}

const chain = await connectChain({ name: "devnet", provider: { kind: "yaci", url: indexer, adminUrl: admin }, deployment });
check(!!chain.hb, "the deployment fits the devnet");

const words = MeshWallet.brew() as string[];
const wallet = await testWalletFrom(chain, words);
await chain.topup!(wallet.address, 2_000);
await waitFor("the faucet funds the test wallet", () => wallet.utxos(), (u) => u.length > 0, 60_000);
const ctx = { chain, wallet };
const tagged = async (datum: string) => (await wallet.utxos()).filter((u) => u.output.plutusData === datum);

// ------------------------------------------------------------- 1. pay me
const payme = await createPayMe(ctx);
ok(`pay me job created in ${payme.txHash}`);

// ------------------------------------------------------------- 2. cheats
{
  const early = await cheatRunEarly(ctx, payme.name).catch((e) => ({ refused: false, sentence: plainError(e) }));
  check(early.refused && early.sentence.startsWith("Refused: this job is not due until"), `run early: ${early.sentence}`);
}

// --------------------------------------------- 3. vesting in turns mode
const recipient = await new MeshWallet({ networkId: 0, fetcher: chain.provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
await recipient.init();
const recipientAddress = await recipient.getChangeAddress();
const start = await chainNow(chain);
const turns = await createVestingJob(ctx, {
  recipient: recipientAddress,
  total: 10n * LOVELACE,
  startTime: start,
  releases: 2,
  interval: 60_000,
  fee: 2n * LOVELACE,
  budget: budgetFor(chain, 2, 2n * LOVELACE),
  graceMs: 30_000,
});
ok(`turns mode vesting job created in ${turns.txHash}`);

// --------------------------------------------- 4. five jobs due together
const groupStart = (await chainNow(chain)) + 60_000;
const group: string[] = [];
for (let i = 0; i < 5; i++) {
  const g = await createVestingJob(ctx, {
    recipient: recipientAddress,
    total: 3n * LOVELACE,
    startTime: groupStart,
    releases: 1,
    interval: 60_000,
    fee: 2n * LOVELACE,
    budget: budgetFor(chain, 1, 2n * LOVELACE),
    graceMs: null,
  });
  group.push(g.name);
}
ok(`five jobs due at the same time created`);

// The cheat that sends the money elsewhere, once the pay me job is due.
await waitFor("the pay me job falls due", () => chainNow(chain), (t) => t >= payme.startTime + payme.interval, 200_000);
{
  // The bot may run it first: then the next release is the target.
  const keep = await cheatKeepMoney(ctx, payme.name).catch((e) => ({ refused: false, sentence: plainError(e) }));
  check(keep.refused && keep.sentence === FORWARDER_REFUSAL, `keep the money: ${keep.sentence}`);
}

// ---------------------------------------------------- 5. library jobs
const net = await connectDevnet(indexer, admin);
const libAdmin = await net.actor(3_000);
const libMember = await net.actor(3_000);
const hb = chain.hb!;
// auto_apply was registered by `just bot deploy`.
const roster = await setupRosterChange(net, hb, libAdmin, libAdmin, { scriptCbor: hb.autoApply.code });
const rosterPolicy = resolveScriptHash(roster.roster.code, "V3");
const settingsJob = await createSettingsJob(ctx, rosterPolicy, { fee: 2n * LOVELACE, budget: budgetFor(chain, 1, 2n * LOVELACE), graceMs: null });
ok(`settings apply job created, due ${new Date(settingsJob.due).toISOString()}`);

const dao = await setupDaoProposal(net, hb, libAdmin, libMember);
const daoJobs = await createDaoJobs(ctx, dao.proposalPolicy, dao.name, ["acceptDraft", "endVotingStage", "endProposal"], {
  fee: 2n * LOVELACE,
  budget: budgetFor(chain, 1, 2n * LOVELACE),
  graceMs: null,
});
ok(`${daoJobs.length} DAO step jobs created`);

// ------------------------------------------ 6. top up and cancel (owner)
{
  const startLater = (await chainNow(chain)) + 30 * 60_000;
  const spare = await createVestingJob(ctx, {
    recipient: recipientAddress,
    total: 4n * LOVELACE,
    startTime: startLater,
    releases: 1,
    interval: 60_000,
    fee: 2n * LOVELACE,
    budget: budgetFor(chain, 1, 2n * LOVELACE),
    graceMs: null,
  });
  const job = (await findJob(chain, spare.name))!;
  const topped = await topUp(ctx, job, 1n * LOVELACE).then(
    () => "sent",
    (e) => plainError(e),
  );
  check(topped.startsWith("A vesting job can not be topped up"), `top up a vesting job: ${topped}`);
  const views = ownedBy(await describeJobs(chain, await readJobs(chain), Date.now()), wallet.keyHash);
  check(views.some((v) => v.name === spare.name && v.verdict.state === "waiting"), "my jobs lists the new job as waiting");
  const before = (await wallet.utxos()).length;
  await cancel(ctx, job);
  check(!(await findJob(chain, spare.name)), `cancel closed the job (wallet had ${before} outputs)`);
}

// ------------------------------------------------- results from the bot
const releases = await waitFor(
  "three pay me releases arrive",
  () => tagged("581c" + payme.forwarderHash),
  (u) => u.length >= PAY_ME.releases,
  9 * 60_000,
);
if (releases) ok(`three releases arrived: ${releases.map((u) => ada(u.output.amount[0]!.quantity)).join(", ")}`);
const refund = await waitFor("the pay me job closes and refunds", () => tagged("5820" + payme.name), (u) => u.length > 0, 120_000);
if (refund) ok(`unused budget came back: ${ada(refund[0]!.output.amount[0]!.quantity)}`);

await waitFor("the turns mode job closes", () => findJob(chain, turns.name), (j) => j === null, 5 * 60_000).then((v) => v === null || ok("the turns mode job ran twice and closed"));
await waitFor("the five grouped jobs close", async () => Promise.all(group.map((g) => findJob(chain, g))), (js) => js.every((j) => j === null), 5 * 60_000).then(
  (v) => v && ok("the five grouped jobs ran"),
);
await waitFor("the settings job closes", () => findJob(chain, settingsJob.name), (j) => j === null, 5 * 60_000).then((v) => v === null || ok("the settings change was applied"));
await waitFor(
  "the DAO step jobs close",
  async () => Promise.all(daoJobs.map((d) => findJob(chain, d.name))),
  (js) => js.every((j) => j === null),
  8 * 60_000,
).then((v) => v && ok("the proposal was accepted, frozen and ended"));

// ------------------------------------------------- the network page's view
const history = await readHistory(chain, 40);
check(history.runs.length >= 10, `history shows ${history.runs.length} runs`);
const grouped = history.runs.find((r) => r.group >= 5);
check(!!grouped && grouped.txFee !== null, grouped ? `a group of ${grouped.group}, ${ada(grouped.txFee! / BigInt(grouped.group))} a job` : "a grouped run in history");
const lateMax = Math.max(...history.runs.map((r) => r.late));
ok(`latest lateness ${Math.round(lateMax / 1000)} s at most`);
const views = await describeJobs(chain, await readJobs(chain), Date.now());
check(
  views.some((v) => v.verdict.state === "refused" && v.verdict.reason.startsWith("Unknown template")),
  "the fixtures' own jobs with an unknown template show as refused",
);

console.log(failures === 0 ? "\nAll app flows passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
