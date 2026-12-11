// Transaction parts for Heartbeat jobs. Every function returns Mesh v2
// `PartEntry[]`, so a caller can put several jobs, and the target contract's
// own parts, into one transaction.

import {
  type Data,
  guard,
  mint,
  output,
  type PartEntry,
  referenceInput,
  spend,
  type UTxO,
  validity,
} from "@meshsdk/core";

import {
  advance,
  burnRedeemer,
  cancelRedeemer,
  createRedeemer,
  type DecodedJob,
  decodeJobDatum,
  dueOf,
  jobDatumToData,
  jobName,
  type JobDatum,
  type OutRef,
  runRedeemer,
  sweepRedeemer,
  topUpRedeemer,
} from "./data.js";
import type { Heartbeat } from "./scripts.js";

/** Converts times to the slot grid, as a TxBuilder does. */
export type Clock = {
  slotAt(time: number): number;
  timeAt(slot: number): number;
};

const lovelaceOf = (u: UTxO): bigint =>
  BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

const refOf = (u: UTxO): OutRef => ({ txHash: u.input.txHash, outputIndex: u.input.outputIndex });

/** The job NFT name held by a job UTxO. */
export function jobNameOf(hb: Heartbeat, u: UTxO): string {
  const unit = u.output.amount.find((a) => a.unit.startsWith(hb.jobHash) && a.unit !== "lovelace");
  if (!unit) throw new Error("Not a job UTxO: no job NFT");
  return unit.unit.slice(hb.jobHash.length);
}

/** A job read from the chain. */
export type Job = { utxo: UTxO; name: string; datum: DecodedJob; lovelace: bigint };

export function readJob(hb: Heartbeat, u: UTxO): Job {
  if (!u.output.plutusData) throw new Error("Job UTxO without an inline datum");
  return {
    utxo: u,
    name: jobNameOf(hb, u),
    datum: decodeJobDatum(u.output.plutusData),
    lovelace: lovelaceOf(u),
  };
}

function jobValue(hb: Heartbeat, name: string, lovelace: bigint) {
  return { lovelace, [hb.jobHash + name]: 1n };
}

/** Rebuild the full datum of a decoded job, with some fields changed. */
export function withFields(hb: Heartbeat, d: DecodedJob, patch: Partial<JobDatum>): Data {
  return jobDatumToData({ ...d, refund: hb.toBech32(d.refund), ...patch });
}

// --------------------------------------------------------------- create

export type CreateJob = {
  /** A wallet UTxO this transaction spends, which makes the NFT unique. */
  seed: UTxO;
  datum: JobDatum;
  /** Lovelace locked as the job's budget. */
  budget: bigint;
  label?: string;
};

export function createJobParts(hb: Heartbeat, p: CreateJob): { name: string; parts: PartEntry[] } {
  if (p.datum.owed !== 0n) throw new Error("A new job owes nothing");
  if (p.budget < p.datum.fee + hb.params.reserve) {
    throw new Error("The budget must cover one fee plus the reserve");
  }
  const seed = refOf(p.seed);
  const name = jobName(seed);
  return {
    name,
    parts: [
      spend.pubKey({ utxo: p.seed }),
      mint.plutus({
        script: hb.job,
        redeemer: { data: createRedeemer(seed) },
        assets: { [name]: 1n },
      }),
      output({
        address: hb.jobAddress,
        value: jobValue(hb, name, p.budget),
        datum: { type: "inline", data: jobDatumToData(p.datum) },
        label: p.label ?? "job",
      }),
    ],
  };
}

// ---------------------------------------------------------- owner actions

export function topUpParts(hb: Heartbeat, job: Job, add: bigint): PartEntry[] {
  return [
    spend.plutus({ utxo: job.utxo, script: hb.job, datum: "inline", redeemer: { data: topUpRedeemer() } }),
    output({
      address: hb.jobAddress,
      value: jobValue(hb, job.name, job.lovelace + add),
      datum: { type: "inline", data: withFields(hb, job.datum, {}) },
    }),
  ];
}

export function sweepParts(hb: Heartbeat, job: Job): PartEntry[] {
  return [
    spend.plutus({ utxo: job.utxo, script: hb.job, datum: "inline", redeemer: { data: sweepRedeemer() } }),
    output({
      address: hb.jobAddress,
      value: jobValue(hb, job.name, job.lovelace - job.datum.owed),
      datum: { type: "inline", data: withFields(hb, job.datum, { owed: 0n }) },
    }),
    output({
      address: hb.params.treasury,
      value: { lovelace: job.datum.owed },
      datum: { type: "inline", data: job.name },
    }),
  ];
}

/** Owner closes the job. `ownerKey` must sign (key owners only). */
export function cancelParts(hb: Heartbeat, job: Job, ownerKey: string): PartEntry[] {
  const owed = job.datum.owed;
  return [
    spend.plutus({ utxo: job.utxo, script: hb.job, datum: "inline", redeemer: { data: cancelRedeemer() } }),
    mint.plutus({ script: hb.job, redeemer: { data: burnRedeemer() }, assets: { [job.name]: -1n } }),
    guard.pubKey({ keyHash: ownerKey }),
    owed >= hb.params.treasuryMin &&
      output({
        address: hb.params.treasury,
        value: { lovelace: owed },
        datum: { type: "inline", data: job.name },
      }),
  ];
}

// -------------------------------------------------------------------- run

/**
 * The longest validity window a run may have, in ms (`run_window` in
 * job_rules.ak). The lower bound is the on-chain "now", so the upper bound
 * keeps it close to the time the run really lands.
 */
export const RUN_WINDOW_MS = 180_000;

/**
 * The upper bound of a run's validity window: at most `RUN_WINDOW_MS` after
 * `now`, before `until` when the target has a deadline, and, for the operator
 * on turn inside the grace window, at or before due + grace.
 */
export function runUntil(d: Pick<JobDatum, "schedule" | "turns">, now: number, signed: boolean, until?: number): number {
  let bound = now + RUN_WINDOW_MS;
  if (until !== undefined) bound = Math.min(bound, until);
  if (signed && d.turns) bound = Math.min(bound, Number(dueOf(d.schedule) + d.turns.grace));
  if (bound <= now) throw new Error("The grace window for this turn has passed");
  return bound;
}

export type RunJob = {
  job: Job;
  /**
   * The target's continuation output among the caller's parts: its label, and
   * its index in the outputs (Mesh keeps outputs in part order, change last).
   * Null when the target does not continue (a final claim, a burned proposal).
   */
  targetOut: { label: string; index: number } | null;
  /** The validity lower bound, in ms, already on the slot grid. */
  now: number;
  /** A validity upper bound, for targets that must act before a deadline. */
  until?: number;
  /**
   * Leave the validity part out, when the caller sets one window for several
   * jobs run in one transaction.
   */
  noValidity?: boolean;
  /** The roster UTxO, for jobs in turns mode. */
  roster?: UTxO;
  /** The operator key that signs, for jobs in turns mode inside the grace window. */
  operatorKey?: string;
  /** Unique label prefix when several jobs run in one transaction. */
  label?: string;
};

export type RunPlan = {
  parts: PartEntry[];
  /** What the operator keeps, before the transaction fee. */
  earned: bigint;
  /** Whether this run closes the job. */
  closes: boolean;
};

/** The parts that run one job. The caller adds the target's own parts. */
export function runParts(hb: Heartbeat, r: RunJob): RunPlan {
  const { job } = r;
  const d = job.datum;
  const now = BigInt(r.now);
  if (now < dueOf(d.schedule)) throw new Error("The job is not due yet");
  const cut = hb.cut(d.fee);
  const owed = d.owed + cut;
  const left = job.lovelace - (d.fee - cut);
  const outOfBudget = left - owed < d.fee + hb.params.reserve;
  const continues = d.anchor.kind === "token" || r.targetOut !== null;
  const closes = d.schedule.kind === "once" || !continues || outOfBudget;
  const prefix = r.label ?? job.name.slice(0, 8);
  const targetOut = r.targetOut;

  const common: PartEntry[] = [
    spend.plutus({
      utxo: job.utxo,
      script: hb.job,
      datum: "inline",
      redeemer: {
        data: (tx) => runRedeemer(targetOut === null ? null : tx.output(targetOut.label)),
      },
    }),
    r.noValidity ? null : validity({ from: r.now, until: runUntil(d, r.now, !!r.operatorKey, r.until) }),
    r.roster ? referenceInput({ utxo: r.roster }) : null,
    r.operatorKey ? guard.pubKey({ keyHash: r.operatorKey }) : null,
  ];

  if (closes) {
    const toTreasury = owed >= hb.params.treasuryMin ? owed : 0n;
    return {
      closes,
      earned: d.fee - cut,
      parts: [
        ...common,
        mint.plutus({ script: hb.job, redeemer: { data: burnRedeemer() }, assets: { [job.name]: -1n } }),
        toTreasury > 0n &&
          output({
            address: hb.params.treasury,
            value: { lovelace: toTreasury },
            datum: { type: "inline", data: job.name },
            label: `${prefix}-treasury`,
          }),
        output({
          address: hb.toBech32(d.refund),
          value: { lovelace: left - toTreasury },
          datum: { type: "inline", data: job.name },
          label: `${prefix}-refund`,
        }),
      ],
    };
  }

  if (d.schedule.kind !== "recurring") throw new Error("unreachable");
  const nextAnchor = d.anchor.kind === "token" ? d.anchor : null;
  return {
    closes,
    earned: d.fee - cut,
    parts: [
      ...common,
      output({
        address: hb.jobAddress,
        value: jobValue(hb, job.name, left),
        datum: {
          type: "inline",
          data: withFields(hb, d, {
            anchor: nextAnchor ?? { kind: "follow", out: targetOut!.index },
            schedule: {
              kind: "recurring",
              nextDue: advance(d.schedule.nextDue, d.schedule.interval, now),
              interval: d.schedule.interval,
            },
            owed,
          }),
        },
        label: `${prefix}-job`,
      }),
    ],
  };
}

/** The first slot start at or after both `time` and `due`. */
export function onGrid(clock: Clock, time: number, due: number): number {
  let t = clock.timeAt(clock.slotAt(Math.max(time, due)));
  if (t < due) t = clock.timeAt(clock.slotAt(due) + 1);
  return t;
}

export { lovelaceOf, refOf };
