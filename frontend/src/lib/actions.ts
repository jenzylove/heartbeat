// Every transaction the app builds. Each function takes the chain and the
// connected wallet, so the same code runs in the page and in a script.

import {
  type PartEntry,
  pubKeyAddress,
  serializeAddressObj,
  scriptAddress as jsonScriptAddress,
  TxPlanError,
  type UTxO,
} from "@meshsdk/core";
import {
  cancelParts,
  claimForParts,
  createJobParts,
  createVestingJobParts,
  DAO_STEPS,
  type DaoStep,
  daoStepJob,
  decodeProposalDatum,
  decodeSettingsDatum,
  dueOf,
  type Heartbeat,
  type Job,
  onGrid,
  rewardAddress,
  runParts,
  settingsApplyJob,
  stepFor,
  TEMPLATES,
  topUpParts,
  type Turns,
  VESTING_HASH,
  vestingForwarder,
} from "heartbeat-off-chain";

import type { Chain } from "./chain.js";
import { failedParts, isRefusal, Plain } from "./errors.js";
import { clock, LOVELACE } from "./format.js";
import { findJob, vestingTarget } from "./jobs.js";
import type { Wallet } from "./wallet.js";

export type Ctx = { chain: Chain; wallet: Wallet };
export type Stage = "building" | "signing" | "sending" | "confirming";
export type OnStage = (stage: Stage) => void;

/** New jobs name Heartbeat's own Tx3 protocol, so every bot runs them. */
export const TEMPLATE = TEMPLATES.heartbeat.hash;

/** The one tap demo: 3 releases of 3 ADA, one every 2 minutes. */
export const PAY_ME = {
  interval: 120_000,
  releases: 3,
  perRelease: 3n * LOVELACE,
  fee: 2n * LOVELACE,
  budget: 9n * LOVELACE,
};

export const NOT_DEPLOYED = "Heartbeat is not deployed on this network yet.";

function heartbeat(chain: Chain): Heartbeat {
  if (!chain.hb) throw new Plain(NOT_DEPLOYED);
  return chain.hb;
}

/** Build, sign with the wallet that pays, send, and wait until the chain shows it. */
export async function send(ctx: Ctx, parts: PartEntry[] | PartEntry[][], onStage?: OnStage): Promise<string> {
  onStage?.("building");
  const tx = await ctx.chain.builder.build(parts as PartEntry[], { payer: ctx.wallet.payer });
  onStage?.("signing");
  await tx.sign();
  onStage?.("sending");
  await tx.submit();
  onStage?.("confirming");
  if (!(await ctx.chain.confirmed(tx.txHash))) {
    throw new Plain("The transaction was sent but has not shown up yet. Check again in a minute.");
  }
  return tx.txHash;
}

/** A wallet UTxO to spend as a job's seed: plain ADA when there is one. */
async function seedOf(wallet: Wallet): Promise<UTxO> {
  const utxos = await wallet.utxos();
  const lovelace = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  const plain = utxos.filter((u) => u.output.amount.length === 1).sort((a, b) => (lovelace(a) < lovelace(b) ? 1 : -1));
  const seed = plain[0] ?? utxos[0];
  if (!seed) throw new Plain("Your wallet is empty. Fund it with test ADA first.");
  return seed;
}

/** Chain time on the builder's slot grid. */
export async function chainNow(chain: Chain, notBefore = 0): Promise<number> {
  return onGrid(chain.builder, await chain.chainTime(), notBefore);
}

/** Turns mode with the deployment's roster. */
export function turnsOf(chain: Chain, graceMs: number): Turns {
  const d = chain.deployment;
  if (!d) throw new Plain(NOT_DEPLOYED);
  return { rosterPolicy: d.roster.policy, rosterName: d.roster.name, grace: BigInt(graceMs) };
}

// ------------------------------------------------------------- vesting jobs

export type VestingInput = {
  recipient: string;
  /** Lovelace that vests in total. */
  total: bigint;
  startTime: number;
  releases: number;
  /** Ms between releases. */
  interval: number;
  fee: bigint;
  budget: bigint;
  /** Grace window in ms for turns mode, or null. */
  graceMs: number | null;
};

/** The smallest budget that pays every release: a run leaving less than fee + reserve closes the job. */
export function budgetFor(chain: Chain, releases: number, fee: bigint): bigint {
  const reserve = chain.hb?.params.reserve ?? 2n * LOVELACE;
  return BigInt(Math.max(releases, 1)) * fee + reserve;
}

/** Whether the forwarder's stake credential is registered already. */
async function forwarderRegistered(chain: Chain, script: Parameters<typeof rewardAddress>[0]): Promise<boolean> {
  const address = rewardAddress(script, chain.networkId);
  try {
    if (chain.history) {
      // Blockfrost says `active` for a registered credential. Yaci Store
      // answers for any credential and leaves it out: then register, and if
      // the ledger says it is registered already, build again without.
      const info = (await chain.get(`accounts/${address}`)) as { active?: boolean };
      return info?.active === true;
    }
    return !!(await chain.provider.fetchAccountInfo(address))?.active;
  } catch {
    return false;
  }
}

export type Created = { txHash: string; name: string; forwarderHash: string; startTime: number; interval: number; releases: number };

export async function createVestingJob(ctx: Ctx, v: VestingInput, onStage?: OnStage): Promise<Created> {
  const hb = heartbeat(ctx.chain);
  const fwd = vestingForwarder(hb, v.recipient);
  let register = !(await forwarderRegistered(ctx.chain, fwd.script));
  for (let attempt = 0; ; attempt++) {
    const created = createVestingJobParts(hb, {
      seed: await seedOf(ctx.wallet),
      owner: { keyHash: ctx.wallet.keyHash, address: ctx.wallet.address },
      recipient: v.recipient,
      vesting: [{ policyId: "", assetName: "", total: v.total }],
      startTime: v.startTime,
      endTime: v.startTime + v.releases * v.interval,
      interval: v.interval,
      fee: v.fee,
      budget: v.budget,
      register,
      template: TEMPLATE,
      turns: v.graceMs === null ? null : turnsOf(ctx.chain, v.graceMs),
    });
    try {
      const txHash = await send(ctx, created.parts as PartEntry[], onStage);
      return { txHash, name: created.name, forwarderHash: fwd.hash, startTime: v.startTime, interval: v.interval, releases: v.releases };
    } catch (err) {
      // The ledger refuses a second registration of the forwarder: build again without it.
      if (register && attempt === 0 && TxPlanError.is(err, "REJECTED")) {
        register = false;
        continue;
      }
      throw err;
    }
  }
}

/** "Pay me every 2 minutes": the wallet funds a job that pays itself. */
export async function createPayMe(ctx: Ctx, onStage?: OnStage): Promise<Created> {
  const start = await chainNow(ctx.chain);
  return createVestingJob(
    ctx,
    {
      recipient: ctx.wallet.address,
      total: PAY_ME.perRelease * BigInt(PAY_ME.releases),
      startTime: start,
      releases: PAY_ME.releases,
      interval: PAY_ME.interval,
      fee: PAY_ME.fee,
      budget: PAY_ME.budget,
      graceMs: null,
    },
    onStage,
  );
}

// ---------------------------------------------------------- library jobs

const scriptAddressOf = (hash: string, networkId: 0 | 1) => serializeAddressObj(jsonScriptAddress(hash), networkId);
const SETTINGS_NAME = "73657474696e6773"; // "settings"

export type FoundSettings = { utxo: UTxO; nextApply: number | null };

export async function findSettings(chain: Chain, policy: string): Promise<FoundSettings> {
  const utxos = await chain.provider.fetchAddressUTxOs(scriptAddressOf(policy, chain.networkId));
  const u = utxos.find((x) => x.output.amount.some((a) => a.unit === policy + SETTINGS_NAME));
  if (!u?.output.plutusData) throw new Plain("No settings instance holds that policy id on this network.");
  try {
    return { utxo: u, nextApply: decodeSettingsDatum(u.output.plutusData).nextApply };
  } catch {
    throw new Plain("That instance is not a settings instance.");
  }
}

export type FoundProposal = { name: string; step: DaoStep | null; startTime: number; utxo: UTxO };

export async function findProposals(chain: Chain, policy: string): Promise<FoundProposal[]> {
  const utxos = await chain.provider.fetchAddressUTxOs(scriptAddressOf(policy, chain.networkId));
  const out: FoundProposal[] = [];
  for (const u of utxos) {
    const nft = u.output.amount.find((a) => a.unit.startsWith(policy) && a.unit !== "lovelace");
    if (!nft || !u.output.plutusData) continue;
    try {
      const d = decodeProposalDatum(u.output.plutusData);
      out.push({ name: nft.unit.slice(policy.length), step: stepFor(d), startTime: d.startTime, utxo: u });
    } catch {
      // Not a proposal.
    }
  }
  if (out.length === 0) throw new Plain("No DAO proposal holds that policy id on this network.");
  return out;
}

export type LibraryInput = { fee: bigint; budget: bigint; graceMs: number | null };

function libraryBase(ctx: Ctx, v: LibraryInput) {
  return {
    owner: { kind: "key" as const, hash: ctx.wallet.keyHash },
    refund: ctx.wallet.address,
    fee: v.fee,
    template: TEMPLATE,
    turns: v.graceMs === null ? null : turnsOf(ctx.chain, v.graceMs),
  };
}

export async function createSettingsJob(ctx: Ctx, policy: string, v: LibraryInput, onStage?: OnStage) {
  const hb = heartbeat(ctx.chain);
  const found = await findSettings(ctx.chain, policy);
  if (found.nextApply === null) throw new Plain("Nothing is waiting to be applied on that instance.");
  const datum = decodeSettingsDatum(found.utxo.output.plutusData!);
  const job = createJobParts(hb, {
    seed: await seedOf(ctx.wallet),
    budget: v.budget,
    datum: settingsApplyJob(libraryBase(ctx, v), { policy, datum }),
  });
  const txHash = await send(ctx, job.parts, onStage);
  return { txHash, name: job.name, due: found.nextApply };
}

/** One job per step, each in its own transaction (a job's mint names its seed). */
export async function createDaoJobs(
  ctx: Ctx,
  policy: string,
  proposalName: string,
  steps: DaoStep[],
  v: LibraryInput,
  onStage?: (step: DaoStep, stage: Stage) => void,
) {
  const hb = heartbeat(ctx.chain);
  const proposal = (await findProposals(ctx.chain, policy)).find((p) => p.name === proposalName);
  if (!proposal) throw new Plain("That proposal is gone.");
  const datum = decodeProposalDatum(proposal.utxo.output.plutusData!);
  const done: { step: DaoStep; txHash: string; name: string }[] = [];
  for (const step of DAO_STEPS.filter((s) => steps.includes(s))) {
    const job = createJobParts(hb, {
      seed: await seedOf(ctx.wallet),
      budget: v.budget,
      datum: daoStepJob(libraryBase(ctx, v), { policy, name: proposalName, datum }, step),
      label: `job-${step}`,
    });
    const txHash = await send(ctx, job.parts, (s) => onStage?.(step, s));
    done.push({ step, txHash, name: job.name });
  }
  return done;
}

// --------------------------------------------------------- owner actions

/**
 * A job that follows its target by output index (vesting jobs) can not be
 * topped up: the top up moves the job to a new transaction, and output 0 of
 * that transaction is the job itself, not the vesting position.
 */
export const canTopUp = (job: Job) => job.datum.anchor.kind !== "follow";

export async function topUp(ctx: Ctx, job: Job, add: bigint, onStage?: OnStage) {
  const hb = heartbeat(ctx.chain);
  if (!canTopUp(job)) throw new Plain("A vesting job can not be topped up: it would lose track of its vesting position.");
  const fresh = (await findJob(ctx.chain, job.name)) ?? job;
  return send(ctx, topUpParts(hb, fresh, add), onStage);
}

export async function cancel(ctx: Ctx, job: Job, onStage?: OnStage) {
  const hb = heartbeat(ctx.chain);
  if (job.datum.owner.kind !== "key" || job.datum.owner.hash !== ctx.wallet.keyHash) {
    throw new Plain("Only the job's owner can cancel it.");
  }
  const fresh = (await findJob(ctx.chain, job.name)) ?? job;
  return send(ctx, cancelParts(hb, fresh, ctx.wallet.keyHash), onStage);
}

// ------------------------------------------------------------ cheat test

export type CheatResult = {
  /** The scripts refused the transaction while it was evaluated. */
  refused: boolean;
  sentence: string;
};

export const FORWARDER_REFUSAL = "Refused: the forwarder only lets released money go to the recipient.";

async function vestingJob(ctx: Ctx, name: string): Promise<{ hb: Heartbeat; job: Job; target: UTxO; recipient: string }> {
  const hb = heartbeat(ctx.chain);
  const job = await findJob(ctx.chain, name);
  if (!job) throw new Plain("This job has closed. Pick another one.");
  if (job.datum.targetScript !== VESTING_HASH) throw new Plain("Pick a vesting job for this test.");
  const target = await vestingTarget(ctx.chain, job);
  if (!target) throw new Plain("This job's vesting position is gone.");
  return { hb, job, target, recipient: hb.toBech32(job.datum.refund) };
}

/** An address of the wallet's own that is not the recipient. */
function thiefAddress(ctx: Ctx, recipient: string): string {
  if (ctx.wallet.address !== recipient) return ctx.wallet.address;
  // Same key, no stake part: still the wallet's money, but not the recipient's address.
  return serializeAddressObj(pubKeyAddress(ctx.wallet.keyHash), ctx.chain.networkId);
}

/**
 * Cheat 1: run the job like a bot, but send the released money to the
 * wallet's own address instead of the recipient (the cheat of
 * off-chain/src/vesting.devnet.test.ts). The transaction is only built:
 * building evaluates every script against the live chain. Never sent.
 */
export async function cheatKeepMoney(ctx: Ctx, jobName: string): Promise<CheatResult> {
  const { hb, job, target, recipient } = await vestingJob(ctx, jobName);
  const due = Number(dueOf(job.datum.schedule));
  // Valid from the due time, so the job's own time rule holds and only the
  // destination of the money is wrong.
  const at = await chainNow(ctx.chain, due);
  const claim = claimForParts(hb, target, recipient, at);
  const thief = thiefAddress(ctx, recipient);
  const recipientLabel = `${claim.continuation ?? "vesting"}-recipient`;
  let redirected = 0;
  const stolen = claim.parts.map((part) => {
    const p = part as { kind?: string; label?: string; output?: { address: string } };
    if (p && p.kind === "output" && p.label === recipientLabel && p.output) {
      redirected += 1;
      return { ...p, output: { ...p.output, address: thief } } as unknown as PartEntry;
    }
    return part;
  });
  if (redirected !== 1) throw new Plain("This job's release could not be set up for the test.");
  const run = runParts(hb, {
    job,
    now: at,
    targetOut: claim.continuation ? { label: claim.continuation, index: 0 } : null,
  });
  return judge(ctx, [stolen, run.parts], (parts) =>
    parts.includes("withdrawal") ? FORWARDER_REFUSAL : "Refused: the contracts would not let the money go elsewhere.",
  );
}

/**
 * Cheat 2: run the job before it is due. The honest claim, but the job's
 * run with a validity range that starts now, before the due time.
 */
export async function cheatRunEarly(ctx: Ctx, jobName: string): Promise<CheatResult> {
  const { hb, job, target, recipient } = await vestingJob(ctx, jobName);
  const due = Number(dueOf(job.datum.schedule));
  const now = await chainNow(ctx.chain);
  if (now >= due) {
    throw new Plain("This job is due now, so running it is allowed. Try again right after its next release.");
  }
  const claim = claimForParts(hb, target, recipient, now);
  // runParts itself refuses to build an early run, so hand it a copy of the
  // job that claims to be due now. The chain still reads the real datum.
  const pretend: Job = {
    ...job,
    datum: {
      ...job.datum,
      schedule:
        job.datum.schedule.kind === "recurring"
          ? { ...job.datum.schedule, nextDue: BigInt(now) }
          : { kind: "once", due: BigInt(now) },
    },
  };
  const run = runParts(hb, {
    job: pretend,
    now,
    targetOut: claim.continuation ? { label: claim.continuation, index: 0 } : null,
  });
  return judge(ctx, [claim.parts, run.parts], () => `Refused: this job is not due until ${clock(due, false)}.`);
}

async function judge(ctx: Ctx, parts: PartEntry[][], reason: (failed: string[]) => string): Promise<CheatResult> {
  try {
    await ctx.chain.builder.build(parts as unknown as PartEntry[], { payer: ctx.wallet.payer });
  } catch (err) {
    if (isRefusal(err)) return { refused: true, sentence: reason(failedParts(err)) };
    throw err;
  }
  // Built without a complaint: it is still never sent.
  return { refused: false, sentence: "The contracts did not refuse this transaction. It was not sent." };
}

