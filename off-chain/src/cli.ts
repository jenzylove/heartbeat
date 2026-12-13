// The operator's command line: `just bot <command>` from the repository root.
//
//   run              run due jobs forever (the default)
//   once             one pass, then print what ran and what waits
//   status           the operator's addresses, balance and every job's state
//   deploy           launch a roster and write deployments/<network>.json
//   bond lock <ADA>  lock a bond under the deployment's roster
//   bond show        this operator's bond and the jobs it accepted
//   bond accept <id> accept turns jobs: only these can ever cost the bond
//   bond exit        start leaving: the bond can be withdrawn after the delay
//   bond withdraw    take the bond back once its exit time has come
//   showcase         the acceptance runs A3, A5 to A8 end to end (src/showcase.ts)
//
// Connection and wallet come from the environment (see .env.example): the
// shared ../.env picks the chain, .env.local holds MNEMONIC and an API key.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import {
  deserializeAddress,
  type MeshWallet,
  type PartEntry,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  launchParts,
  registerWithdrawalScript,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
} from "@contracts-library/meshjs";

import { acceptParts, bondAddress, exitParts, lockBondParts, readBonds, withdrawBondParts } from "./bond.js";
import { Bot, type Run, storeAddress, verifyTemplates } from "./bot.js";
import { rosterToData, type Roster } from "./data.js";
import { bondConfigOf, type Deployment, describeDeployment, heartbeatOf, rosterOf } from "./deployment.js";
import { onGrid } from "./job.js";
import { type ChainProvider, connectFromEnv, type HeartbeatEnv, loadEnv } from "./node.js";
import { DEFAULT_JOB_PARAMS, Heartbeat, scriptHash } from "./scripts.js";
import { showcase } from "./showcase.js";
import { TEMPLATES } from "./templates.js";
import { mnemonicOperator } from "./tx3.js";
import { createVestingJobParts } from "./vesting.js";

const ADA = 1_000_000n;
const ada = (l: bigint) => `${(Number(l) / 1e6).toFixed(2)} ADA`;
const stamp = () => new Date().toISOString().slice(11, 19);
const say = (line: string) => console.log(line);

class Exit extends Error {}
const fail = (line: string): never => {
  throw new Exit(line);
};

type Ctx = {
  env: HeartbeatEnv;
  provider: ChainProvider;
  wallet: MeshWallet;
  builder: TxBuilder;
  address: string;
  keyHash: string;
  store: string;
  networkName: string;
  deploymentPath: string;
  chainTime(): Promise<number>;
  confirmed(txHash: string): Promise<void>;
  submit(parts: PartEntry[]): Promise<string>;
};

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function connect(): Promise<Ctx> {
  const loaded = loadEnv();
  if (!loaded.ok) {
    fail(`Missing settings: ${loaded.missing.join(", ")}. Copy off-chain/.env.example to off-chain/.env.local and fill it in.`);
  }
  const env = (loaded as { ok: true; env: HeartbeatEnv }).env;
  const { provider, wallet, network } = await connectFromEnv(env);
  const builder = new TxBuilder({ network, provider });
  const address = await wallet.getChangeAddress();
  const keyHash = deserializeAddress(address).pubKeyHash;
  const networkName = env.provider.kind === "yaci" ? "devnet" : env.network;
  const deploymentPath = resolve(process.env.HEARTBEAT_DEPLOYMENT?.trim() || `../deployments/${networkName}.json`);
  const chainTime = async () => Number((await provider.get("blocks/latest")).time) * 1000;
  const confirmed = async (txHash: string) => {
    for (let i = 0; i < 120; i++) {
      try {
        if ((await provider.fetchUTxOs(txHash)).length > 0) return;
      } catch {
        // Not indexed yet.
      }
      await new Promise((r) => setTimeout(r, 2_000));
    }
    fail(`Transaction ${txHash} did not show up on chain. It may still land; check an explorer.`);
  };
  const submit = async (parts: PartEntry[]) => {
    const tx = await builder.build(parts, { payer: wallet });
    await tx.sign();
    await tx.submit();
    await confirmed(tx.txHash);
    return tx.txHash;
  };
  return {
    env,
    provider,
    wallet,
    builder,
    address,
    keyHash,
    store: storeAddress(keyHash, env.networkId),
    networkName,
    deploymentPath,
    chainTime,
    confirmed,
    submit,
  };
}

function readDeployment(ctx: Ctx): Deployment {
  if (!existsSync(ctx.deploymentPath)) {
    fail(`No deployment at ${ctx.deploymentPath}. Run \`just bot deploy\` first, or set HEARTBEAT_DEPLOYMENT.`);
  }
  const d = JSON.parse(readFileSync(ctx.deploymentPath, "utf8")) as Deployment;
  if (d.networkId !== ctx.env.networkId) fail(`${ctx.deploymentPath} is for another network.`);
  return d;
}

const total = (us: UTxO[]) =>
  us.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);

async function makeBot(ctx: Ctx, d: Deployment): Promise<Bot> {
  verifyTemplates();
  const trp = (process.env.TRP_URL ?? "").trim();
  const words = ctx.env.mnemonic;
  const maxGroup = Number(process.env.BOT_MAX_GROUP ?? "") || undefined;
  const c = bondConfigOf(d);
  return new Bot({
    hb: heartbeatOf(d),
    provider: ctx.provider,
    builder: ctx.builder,
    operator: { wallet: ctx.wallet, address: ctx.address, keyHash: ctx.keyHash },
    chainTime: ctx.chainTime,
    store: ctx.store,
    tx3: trp ? { trp, party: await mnemonicOperator(ctx.address, words) } : undefined,
    maxGroup,
    bonds: { exitDelay: c.exitDelay, bondMin: c.bondMin },
    log: (line) => say(`${stamp()} ${line}`),
  });
}

const describeRun = (r: Run) =>
  `${r.kind} ${r.jobs.length > 1 ? `x${r.jobs.length} ` : ""}via ${r.via}: fee ${ada(r.fee)}` +
  `${r.jobs.length > 1 ? ` (${ada(r.fee / BigInt(r.jobs.length))} a job)` : ""}, tx ${r.txHash}` +
  `${r.slashed ? `, slashed bond ${r.slashed}` : ""}`;

async function cmdRun(ctx: Ctx, once: boolean) {
  const d = readDeployment(ctx);
  const bot = await makeBot(ctx, d);
  say(`Operator ${ctx.address}`);
  say(`Network ${d.network}, jobs at ${d.job.address}${process.env.TRP_URL ? ", runs built from Tx3" : ""}`);
  if (once) {
    const r = await bot.tick();
    for (const run of r.ran) say(`ran ${describeRun(run)}`);
    for (const f of r.failed) say(`failed ${f.jobs.join(",")}: ${f.error}`);
    for (const s of r.skipped) say(`waiting ${s.job.slice(0, 16)}: ${s.reason}`);
    if (!r.ran.length && !r.failed.length && !r.skipped.length) say("No jobs on chain yet.");
    return;
  }
  const every = Number(process.env.BOT_INTERVAL_MS ?? "") || 20_000;
  say(`Checking every ${every / 1000} s. Ctrl+C stops.`);
  const stop = new AbortController();
  process.on("SIGINT", () => stop.abort());
  process.on("SIGTERM", () => stop.abort());
  await bot.runForever(every, stop.signal);
}

async function cmdStatus(ctx: Ctx) {
  say(`Operator  ${ctx.address}`);
  say(`Key hash  ${ctx.keyHash}`);
  say(`Store     ${ctx.store}`);
  say(`Balance   ${ada(total(await ctx.provider.fetchAddressUTxOs(ctx.address)))}`);
  if (!existsSync(ctx.deploymentPath)) {
    say(`No deployment yet at ${ctx.deploymentPath}.`);
    return;
  }
  const d = readDeployment(ctx);
  const roster = rosterOf(d);
  say(`Roster    ${roster.operators.length} operator(s), turns of ${Number(roster.turnLength) / 1000} s`);
  say(`On roster ${roster.operators.includes(ctx.keyHash) ? "yes" : "no"}`);
  const bond = readBonds(heartbeatOf(d), bondConfigOf(d), await ctx.provider.fetchAddressUTxOs(d.bonds.address)).find(
    (b) => b.datum.operator === ctx.keyHash,
  );
  say(`Bond      ${bond ? ada(total([bond.utxo])) + (bond.datum.exitAt !== null ? ", leaving" : "") : "none"}`);
  const bot = await makeBot(ctx, d);
  const { ready, skipped } = await bot.classify(await bot.jobs(), await ctx.chainTime());
  say(`Jobs      ${ready.length} due, ${skipped.length} waiting`);
  for (const r of ready) say(`  due     ${r.job.name.slice(0, 16)} ${r.kind}`);
  for (const s of skipped) say(`  waiting ${s.job.slice(0, 16)} ${s.reason}`);
}

async function cmdDeploy(ctx: Ctx, args: string[]) {
  if (existsSync(ctx.deploymentPath) && !args.includes("--force")) {
    fail(`${ctx.deploymentPath} already exists. Pass --force to replace it.`);
  }
  const ms = (name: string, fallback: number) => Number(flag(args, name) ?? fallback);
  const lovelace = (name: string, fallback: number) => BigInt(Math.round(Number(flag(args, name) ?? fallback) * 1e6));
  const operators = (flag(args, "operators") ?? ctx.keyHash).split(",").map((s) => s.trim()).filter(Boolean);
  for (const o of operators) if (!/^[0-9a-f]{56}$/.test(o)) fail(`${o} is not a key hash (56 hex characters).`);
  const hb = new Heartbeat({ treasury: flag(args, "treasury") ?? ctx.address, ...DEFAULT_JOB_PARAMS }, ctx.env.networkId);
  const roster: Roster = {
    operators,
    turnLength: BigInt(ms("turn-length", 120_000)),
    penalty: lovelace("penalty", 5),
    ownerShare: BigInt(flag(args, "owner-share") ?? 50),
  };
  const applyDelay = ms("apply-delay", 120_000);
  const bonds = { exitDelay: BigInt(ms("exit-delay", 600_000)), bondMin: lovelace("bond-min", 10) };
  const txs: Record<string, string> = {};

  // Roster changes are applied by any bot once their delay is over, through
  // auto_apply, whose stake credential must be registered once per network.
  try {
    txs.registerAutoApply = await ctx.submit([registerWithdrawalScript(hb.autoApply)]);
    say(`Registered auto_apply in ${txs.registerAutoApply}`);
  } catch {
    say("auto_apply is already registered on this network (or the registration was refused).");
  }

  const seed = (await ctx.wallet.getUtxos()).find(
    (u) => u.output.amount.length === 1 && BigInt(u.output.amount[0]!.quantity) >= 5n * ADA,
  );
  if (!seed) fail("The wallet needs an ADA only UTxO of at least 5 ADA to launch the roster.");
  const applyAuth = { kind: "script" as const, hash: hb.autoApplyHash };
  const script = settingsScript({
    seedUtxo: seed!.input,
    proposeAuth: { kind: "key", hash: ctx.keyHash },
    applyAuth,
    applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  txs.launchRoster = await ctx.submit(
    launchParts({
      script,
      seedUtxo: seed!,
      datum: { current: rosterToData(roster), next: null, nextApply: null },
      applyAuth,
      authorizer: { scriptCbor: hb.autoApply.code },
      minUtxoLovelace: 3_000_000n,
      networkId: ctx.env.networkId,
    }),
  );
  say(`Launched the roster in ${txs.launchRoster}`);

  const d = describeDeployment({
    network: ctx.networkName,
    hb,
    roster: {
      ...roster,
      policy: scriptHash(script),
      name: SETTINGS_TOKEN_NAME,
      address: settingsScriptAddress(script, ctx.env.networkId),
      admin: ctx.keyHash,
      applyDelay,
    },
    bonds,
    txs,
  });
  mkdirSync(dirname(ctx.deploymentPath), { recursive: true });
  writeFileSync(ctx.deploymentPath, `${JSON.stringify(d, null, 2)}\n`);
  say(`Wrote ${ctx.deploymentPath}`);
  say(`Jobs live at ${d.job.address}; bonds at ${d.bonds.address}.`);
}

/**
 * `vesting <releases> <minutes> <ADA each> [fee ADA]`: a vesting job from this
 * wallet that pays this wallet, run by any bot. Used for the always open demo
 * job the app shows to visitors who have no wallet.
 */
async function cmdVesting(ctx: Ctx, args: string[]) {
  const d = readDeployment(ctx);
  const hb = heartbeatOf(d);
  const releases = Number(args[0]);
  const minutes = Number(args[1]);
  const each = Number(args[2]);
  const fee = BigInt(Math.round(Number(args[3] ?? "1") * 1e6));
  if (!(releases >= 1 && minutes >= 2 && each >= 1)) fail("Usage: vesting <releases> <minutes between> <ADA each> [fee ADA]");
  const interval = minutes * 60_000;
  const start = await ctx.chainTime();
  const seeds = (await ctx.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
  const seed = seeds.sort((x, y) => (total([y]) > total([x]) ? 1 : -1))[0] ?? fail("This wallet has no plain ADA output to start from.");
  for (const register of [true, false]) {
    const created = createVestingJobParts(hb, {
      seed,
      owner: { keyHash: ctx.keyHash, address: ctx.address },
      recipient: ctx.address,
      vesting: [{ policyId: "", assetName: "", total: BigInt(Math.round(each * 1e6)) * BigInt(releases) }],
      startTime: start,
      endTime: start + releases * interval,
      interval,
      fee,
      budget: BigInt(releases) * fee + hb.params.reserve,
      register,
      template: TEMPLATES.heartbeat.hash,
      turns: null,
    });
    try {
      const tx = await ctx.submit(created.parts.flat() as PartEntry[]);
      say(`Created vesting job ${created.name} in ${tx}: ${releases} releases of ${each} ADA, every ${minutes} min, fee ${ada(fee)}.`);
      return;
    } catch (err) {
      if (!register) throw err;
      // The forwarder's credential is registered already: build again without.
    }
  }
}

async function cmdBond(ctx: Ctx, args: string[]) {
  const d = readDeployment(ctx);
  const hb = heartbeatOf(d);
  const c = bondConfigOf(d);
  const mine = async () =>
    readBonds(hb, c, await ctx.provider.fetchAddressUTxOs(bondAddress(hb, c))).find(
      (b) => b.datum.operator === ctx.keyHash,
    );
  switch (args[0]) {
    case "lock": {
      const amount = BigInt(Math.round(Number(args[1] ?? Number(c.bondMin) / 1e6) * 1e6));
      if (amount < c.bondMin) fail(`A bond starts at ${ada(c.bondMin)}.`);
      if (!rosterOf(d).operators.includes(ctx.keyHash)) {
        say("Note: this key is not on the roster yet, so it is never on turn until the roster adds it.");
      }
      say(`Locked ${ada(amount)} in ${await ctx.submit(lockBondParts(hb, c, ctx.keyHash, amount))}`);
      return;
    }
    case "show":
    case undefined: {
      const b = await mine();
      if (!b) return say("No bond for this key.");
      say(`Bond ${b.utxo.input.txHash}#${b.utxo.input.outputIndex}: ${ada(total([b.utxo]))}`);
      if (b.datum.exitAt !== null) say(`Leaving: withdraw from ${new Date(Number(b.datum.exitAt)).toISOString()}`);
      say(b.datum.accepted.length ? `Accepted jobs: ${b.datum.accepted.join(", ")}` : "Accepted jobs: none yet");
      return;
    }
    case "accept": {
      const b = (await mine()) ?? fail("No bond for this key.");
      const jobs = args.slice(1).filter((j) => /^[0-9a-f]{64}$/.test(j));
      if (jobs.length === 0) fail("Name the jobs to accept, by their 64 character job id.");
      say(`Accepted ${jobs.length} job(s) in ${await ctx.submit(acceptParts(hb, c, { bond: b.utxo, jobs }))}`);
      return;
    }
    case "exit": {
      const b = (await mine()) ?? fail("No bond for this key.");
      const now = onGrid(ctx.builder, await ctx.chainTime(), 0);
      const until = now + 120_000;
      const tx = await ctx.submit(exitParts(hb, c, { bond: b.utxo, now, until }));
      say(`Leaving in ${tx}. Withdraw from ${new Date(until + Number(c.exitDelay)).toISOString()}.`);
      return;
    }
    case "withdraw": {
      const b = (await mine()) ?? fail("No bond for this key.");
      if (b.datum.exitAt === null) fail("Run `just bot bond exit` first.");
      const now = onGrid(ctx.builder, await ctx.chainTime(), 0);
      if (BigInt(now) < b.datum.exitAt!) fail(`Not yet: withdraw from ${new Date(Number(b.datum.exitAt)).toISOString()}.`);
      say(`Withdrew ${ada(total([b.utxo]))} in ${await ctx.submit(withdrawBondParts(hb, c, { bond: b.utxo, now }))}`);
      return;
    }
    default:
      fail(`Unknown bond command "${args[0]}". Use lock, show, accept, exit or withdraw.`);
  }
}

const HELP = `Usage: just bot [command]

  run              run due jobs forever (the default)
  once             one pass, then print what ran and what waits
  status           addresses, balance, roster, bond and every job's state
  deploy           launch a roster and write deployments/<network>.json
                   [--operators k1,k2] [--treasury addr] [--turn-length ms]
                   [--penalty ADA] [--owner-share %] [--apply-delay ms]
                   [--exit-delay ms] [--bond-min ADA] [--force]
  vesting <n> <min> <ADA> [fee]
                   a vesting job paying this wallet: n releases, every min
  bond lock [ADA]  lock a bond under the deployment's roster
  bond show        this operator's bond and the jobs it accepted
  bond accept <id> accept turns jobs: only these can ever cost the bond
  bond exit        start leaving
  bond withdraw    take the bond back after the exit delay
  showcase         the acceptance runs end to end: pay me, a grouped run,
                   DAO steps, a settings apply and a slash (needs MNEMONIC_B,
                   a second operator on the roster that never runs)

Settings: off-chain/.env.local (see off-chain/.env.example).`;

async function main() {
  const [command = "run", ...args] = process.argv.slice(2);
  if (command === "help" || command === "--help" || command === "-h") return say(HELP);
  const known = ["run", "once", "status", "deploy", "bond", "showcase", "vesting"];
  if (!known.includes(command)) fail(`Unknown command "${command}".\n\n${HELP}`);
  const ctx = await connect();
  if (command === "run" || command === "once") return cmdRun(ctx, command === "once");
  if (command === "status") return cmdStatus(ctx);
  if (command === "vesting") return cmdVesting(ctx, args);
  if (command === "deploy") return cmdDeploy(ctx, args);
  if (command === "showcase") {
    const d = readDeployment(ctx);
    const bWords = (process.env.MNEMONIC_B ?? "").trim();
    return showcase(
      {
        provider: ctx.provider,
        builder: ctx.builder,
        networkName: ctx.networkName,
        deploymentPath: ctx.deploymentPath,
        chainTime: ctx.chainTime,
        a: { wallet: ctx.wallet, address: ctx.address, keyHash: ctx.keyHash },
        bWords: bWords ? bWords.split(/\s+/) : null,
        makeBot: () => makeBot(ctx, d),
        say,
        fail,
      },
      d,
    );
  }
  return cmdBond(ctx, args);
}

main().catch((err) => {
  if (err instanceof Exit) {
    console.error(err.message);
  } else {
    // One plain line; the detail goes to the debug output only when asked for.
    console.error(`Something went wrong: ${(err as Error).message ?? err}`);
    if (process.env.DEBUG) console.error(err);
  }
  process.exit(1);
});
