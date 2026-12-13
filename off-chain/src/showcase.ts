// `just bot showcase`: the acceptance runs, end to end, on the deployment's
// network (preprod, or a local devnet for a dry run). Operator A (MNEMONIC)
// sets up the jobs and runs the bot; operator B (MNEMONIC_B) is on the roster
// but never runs, so a job due in B's turn is run late by A, and B's bond is
// slashed in that same run.
//
//   A3  a vesting job pays A three times, 2 minutes apart, without a signature
//   A5  five jobs due together are run in one grouped transaction
//   A6  a DAO proposal is accepted, frozen and ended by the bot
//   A7  a roster change is applied by the bot after its delay
//   A8  a missed turn slashes the late operator, and the owner gets the share
//
// The transactions are written to deployments/<network>-showcase.json and
// printed as a table for the README.

import { writeFileSync } from "node:fs";

import { MeshWallet, type PartEntry, TxBuilder, type UTxO } from "@meshsdk/core";
import { SETTINGS_TOKEN_NAME, settingsScriptAddress } from "@contracts-library/meshjs";

import { acceptParts, bondAddress, lockBondParts, readBonds } from "./bond.js";
import type { Bot, Run } from "./bot.js";
import { bondConfigOf, type Deployment, heartbeatOf, rosterOf } from "./deployment.js";
import { DEVNET_PACE, PREPROD_PACE, setupDaoProposal, setupRosterChange } from "./fixtures.devnet.js";
import { onGrid } from "./job.js";
import type { ChainProvider } from "./node.js";
import { scriptHash } from "./scripts.js";
import { TEMPLATES } from "./templates.js";
import { createVestingJobParts } from "./vesting.js";

const ADA = 1_000_000n;
const TEMPLATE = TEMPLATES.heartbeat.hash;

type Actor = { wallet: MeshWallet; address: string; keyHash: string };

export type ShowcaseCtx = {
  provider: ChainProvider;
  builder: TxBuilder;
  networkName: string;
  deploymentPath: string;
  chainTime(): Promise<number>;
  a: Actor;
  bWords: string[] | null;
  makeBot(): Promise<Bot>;
  say(line: string): void;
  fail(line: string): never;
};

const lovelaceOf = (us: UTxO[]) =>
  us.reduce((s, u) => s + BigInt(u.output.amount.find((x) => x.unit === "lovelace")?.quantity ?? "0"), 0n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function showcase(ctx: ShowcaseCtx, d: Deployment) {
  const { provider, builder, say, fail } = ctx;
  const hb = heartbeatOf(d);
  const roster = rosterOf(d);
  const bonds = bondConfigOf(d);
  const devnet = ctx.networkName === "devnet";
  const pace = devnet ? DEVNET_PACE : PREPROD_PACE;

  if (!ctx.bWords) fail("Set MNEMONIC_B to a second operator's wallet (it never runs, so its bond is the one slashed).");
  const bWallet = new MeshWallet({ networkId: hb.networkId, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: ctx.bWords! } });
  await bWallet.init();
  const bAddress = await bWallet.getChangeAddress();
  const { deserializeAddress } = await import("@meshsdk/core");
  const b: Actor = { wallet: bWallet, address: bAddress, keyHash: deserializeAddress(bAddress).pubKeyHash };
  const a = ctx.a;
  if (roster.operators.length !== 2 || !roster.operators.includes(a.keyHash) || !roster.operators.includes(b.keyHash)) {
    fail(`The roster must list exactly A and B. Run: just bot deploy --force --operators ${a.keyHash},${b.keyHash}`);
  }

  const confirmed = async (txHash: string) => {
    for (let i = 0; i < 150; i++) {
      try {
        const u = await provider.fetchUTxOs(txHash);
        if (u.length > 0) return u;
      } catch {
        // Not indexed yet.
      }
      await sleep(2_000);
    }
    return fail(`Transaction ${txHash} did not show up on chain.`);
  };
  const net = {
    provider,
    builder,
    confirmed,
    utxosAt: (address: string) => provider.fetchAddressUTxOs(address),
    tipTime: ctx.chainTime,
    async until(time: number) {
      while ((await ctx.chainTime()) <= time) await sleep(3_000);
    },
  };
  const submit = async (parts: PartEntry[] | PartEntry[][], who: Actor) => {
    const tx = await builder.build(parts as PartEntry[], { payer: who.wallet });
    await tx.sign();
    await tx.submit();
    await confirmed(tx.txHash);
    return tx.txHash;
  };
  const record: Record<string, unknown> = { network: ctx.networkName, startedAt: new Date().toISOString() };

  // B needs ADA for its bond and the DAO stake; A pays it.
  if (lovelaceOf(await bWallet.getUtxos()) < 150n * ADA) {
    const { output } = await import("@meshsdk/core");
    say(`Funding operator B: ${await submit([output({ address: b.address, value: { lovelace: 300n * ADA } })], a)}`);
  }
  const bondsAt = async () => readBonds(hb, bonds, await provider.fetchAddressUTxOs(bondAddress(hb, bonds)));
  for (const op of [a, b]) {
    if (!(await bondsAt()).some((x) => x.datum.operator === op.keyHash)) {
      say(`Bond for ${op === a ? "A" : "B"}: ${await submit(lockBondParts(hb, bonds, op.keyHash, 30n * ADA), op)}`);
    }
  }
  const bBondBefore = lovelaceOf((await bondsAt()).filter((x) => x.datum.operator === b.keyHash).map((x) => x.utxo));

  // A vesting job; the forwarder's stake credential is registered on first use.
  const vestingJob = async (p: {
    recipient: string;
    total: bigint;
    startTime: number;
    releases: number;
    interval: number;
    turns?: boolean;
  }) => {
    for (const register of [true, false]) {
      const [seed] = (await a.wallet.getUtxos()).filter((u) => u.output.amount.length === 1).sort((x, y) => (lovelaceOf([y]) > lovelaceOf([x]) ? 1 : -1));
      const created = createVestingJobParts(hb, {
        seed: seed!,
        owner: { keyHash: a.keyHash, address: a.address },
        recipient: p.recipient,
        vesting: [{ policyId: "", assetName: "", total: p.total }],
        startTime: p.startTime,
        endTime: p.startTime + p.releases * p.interval,
        interval: p.interval,
        fee: 2n * ADA,
        budget: BigInt(p.releases) * 2n * ADA + hb.params.reserve,
        register,
        template: TEMPLATE,
        turns: p.turns ? { rosterPolicy: d.roster.policy, rosterName: d.roster.name, grace: 60_000n } : null,
      });
      try {
        return { name: created.name, txHash: await submit(created.parts as PartEntry[][], a), forwarder: created.forwarder.hash };
      } catch (err) {
        if (!register) throw err;
      }
    }
    throw new Error("unreachable");
  };

  // A3: A pays itself at least 3 times, 2 minutes apart. On preprod the
  // fixtures below take five to eight minutes to set up before the bot
  // starts, so the releases begin after that and after the A5 group (else the
  // first claim joins the A5 group as its fifth job). A busy bot on preprod
  // can still claim two releases in one run, so there are five there.
  const now = onGrid(builder, await ctx.chainTime(), 0);
  const payMeStart = devnet ? now : onGrid(builder, now + 540_000, 0);
  const payMeReleases = devnet ? 3 : 5;
  const payMe = await vestingJob({ recipient: a.address, total: BigInt(3 * payMeReleases) * ADA, startTime: payMeStart, releases: payMeReleases, interval: 120_000 });
  say(`A3 pay me job ${payMe.name.slice(0, 16)} in ${payMe.txHash}`);
  record.A3 = { job: payMe.name, created: payMe.txHash };

  // A5: five jobs due together, to a fresh recipient.
  const recipient = await (async () => {
    const w = new MeshWallet({ networkId: hb.networkId, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await w.init();
    return w.getChangeAddress();
  })();
  const groupStart = onGrid(builder, (await ctx.chainTime()) + (devnet ? 60_000 : 120_000), 0);
  const group: string[] = [];
  for (let i = 0; i < 5; i++) {
    const g = await vestingJob({ recipient, total: 3n * ADA, startTime: groupStart, releases: 1, interval: 60_000 });
    group.push(g.name);
  }
  say(`A5 five jobs due at ${new Date(groupStart + 60_000).toISOString()}`);
  record.A5 = { jobs: group };

  // A8: a turns job due in B's turn, which B never takes.
  const turn = Number(roster.turnLength);
  const bIndex = roster.operators.indexOf(b.keyHash);
  let due = onGrid(builder, (await ctx.chainTime()) + (devnet ? 90_000 : 240_000), 0);
  while (Math.floor(due / turn) % roster.operators.length !== bIndex) due += 1_000;
  due += 5_000; // clear of the turn's edge
  const late = await vestingJob({ recipient, total: 4n * ADA, startTime: due - 60_000, releases: 1, interval: 60_000, turns: true });
  say(`A8 turns job ${late.name.slice(0, 16)} due ${new Date(due).toISOString()} in B's turn`);
  // B accepts the job in its bond: only an accepted job can ever cost a bond.
  const bBond = (await bondsAt()).find((x) => x.datum.operator === b.keyHash)!;
  say(`A8 B accepts it: ${await submit(acceptParts(hb, bonds, { bond: bBond.utxo, jobs: [late.name] }), b)}`);
  record.A8 = { job: late.name, due, created: late.txHash };

  // A7: a roster change applied by the bot after its delay (a roster of its own).
  const rosterFx = await setupRosterChange(net as never, hb, a, a, { scriptCbor: hb.autoApply.code }, TEMPLATE, pace);
  const rosterPolicy = scriptHash(rosterFx.roster);
  say(`A7 roster change proposed on ${rosterPolicy.slice(0, 16)}, applies from ${new Date(rosterFx.proposed.nextApply!).toISOString()}`);
  record.A7 = { policy: rosterPolicy, job: rosterFx.jobName, address: settingsScriptAddress(rosterFx.roster, hb.networkId), token: SETTINGS_TOKEN_NAME };

  // A6: a DAO proposal with a job for each of its three steps.
  const dao = await setupDaoProposal(net as never, hb, a, b, TEMPLATE, pace);
  say(`A6 proposal ${dao.name.slice(0, 16)} with ${dao.jobs.length} step jobs`);
  record.A6 = { policy: dao.proposalPolicy, proposal: dao.name, jobs: dao.jobs };

  // Run A's bot until every job above has closed.
  const watched = new Set([payMe.name, ...group, late.name, rosterFx.jobName, ...dao.jobs.map((j) => j.name)]);
  const runs: Run[] = [];
  const bot = await ctx.makeBot();
  const deadline = Date.now() + (devnet ? 15 : 45) * 60_000;
  while (Date.now() < deadline) {
    const r = await bot.tick();
    for (const run of r.ran) {
      if (!run.jobs.some((j) => watched.has(j))) continue;
      runs.push(run);
      say(`ran ${run.kind}${run.jobs.length > 1 ? ` x${run.jobs.length}` : ""} in ${run.txHash}${run.slashed ? `, slashed ${run.slashed}` : ""}`);
    }
    for (const f of r.failed) say(`failed ${f.jobs.map((j) => j.slice(0, 8)).join(",")}: ${f.error}`);
    const open = (await bot.jobs()).filter((j) => watched.has(j.name)).length;
    if (open === 0) break;
    await sleep(10_000);
  }

  const ranFor = (name: string) => runs.filter((r) => r.jobs.includes(name));
  const grouped = runs.find((r) => r.jobs.filter((j) => group.includes(j)).length >= 5);
  const slash = runs.find((r) => r.jobs.includes(late.name) && r.slashed);
  const bBondAfter = lovelaceOf((await bondsAt()).filter((x) => x.datum.operator === b.keyHash).map((x) => x.utxo));
  const single = runs.filter((r) => r.kind === "vesting" && r.jobs.length === 1);
  const results = {
    A3: { runs: ranFor(payMe.name).map((r) => r.txHash), pass: ranFor(payMe.name).length >= 3 },
    A5: grouped
      ? {
          tx: grouped.txHash,
          jobs: grouped.jobs.length,
          feePerJob: (grouped.fee / BigInt(grouped.jobs.length)).toString(),
          singleRunFee: single.length ? (single.reduce((s, r) => s + r.fee, 0n) / BigInt(single.length)).toString() : null,
          pass: true,
        }
      : { pass: false },
    A6: { runs: dao.jobs.map((j) => ranFor(j.name).map((r) => r.txHash)).flat(), pass: dao.jobs.every((j) => ranFor(j.name).length > 0) },
    A7: { runs: ranFor(rosterFx.jobName).map((r) => r.txHash), pass: ranFor(rosterFx.jobName).length > 0 },
    A8: slash
      ? { tx: slash.txHash, bond: slash.slashed, bBondBefore: bBondBefore.toString(), bBondAfter: bBondAfter.toString(), pass: bBondAfter < bBondBefore }
      : { pass: false },
  };
  Object.assign(record, { results, finishedAt: new Date().toISOString() });
  const file = ctx.deploymentPath.replace(/\.json$/, "-showcase.json");
  writeFileSync(file, `${JSON.stringify(record, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`);

  say("");
  say("| Test | Result | Transaction |");
  say("|---|---|---|");
  say(`| A3 three releases, no signature | ${results.A3.pass ? "pass" : "FAIL"} | ${results.A3.runs.join(", ")} |`);
  say(
    `| A5 grouped run | ${results.A5.pass ? `pass, ${(results.A5 as { jobs: number }).jobs} jobs, ${Number((results.A5 as { feePerJob: string }).feePerJob) / 1e6} ADA a job` : "FAIL"} | ${(results.A5 as { tx?: string }).tx ?? ""} |`,
  );
  say(`| A6 DAO accepted, frozen, ended | ${results.A6.pass ? "pass" : "FAIL"} | ${results.A6.runs.join(", ")} |`);
  say(`| A7 settings applied after delay | ${results.A7.pass ? "pass" : "FAIL"} | ${results.A7.runs.join(", ")} |`);
  say(
    `| A8 late operator slashed | ${results.A8.pass ? `pass, B's bond ${Number(bBondBefore) / 1e6} to ${Number(bBondAfter) / 1e6} ADA` : "FAIL"} | ${(results.A8 as { tx?: string }).tx ?? ""} |`,
  );
  say(`Wrote ${file}`);
  const failed = Object.values(results).filter((r) => !r.pass).length;
  if (failed) fail(`${failed} of the acceptance runs did not pass.`);
}
