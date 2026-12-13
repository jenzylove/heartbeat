// Plutus Data encoders for the Heartbeat types in on-chain/lib/heartbeat/types.ak.
// Constructor order must match the Aiken declarations exactly.

import {
  type Data,
  deserializeDatum,

  mConStr0,
  mConStr1,
  mConStr2,
  mConStr3,
  resolveDataHash,
} from "@meshsdk/core";
import { addressToData, credentialToData, type Credential } from "@contracts-library/meshjs";

export type OutRef = { txHash: string; outputIndex: number };

export type Anchor =
  | { kind: "token"; policy: string; name: string }
  | { kind: "ref"; ref: OutRef }
  /** Output `out` of the transaction that produced the job UTxO. */
  | { kind: "follow"; out: number };

export type Schedule =
  | { kind: "recurring"; nextDue: bigint; interval: bigint }
  | { kind: "once"; due: bigint };

export type Turns = { rosterPolicy: string; rosterName: string; grace: bigint };

export type JobDatum = {
  owner: Credential;
  /** bech32 address the budget returns to when the job closes. */
  refund: string;
  targetScript: string;
  anchor: Anchor;
  actions: number[];
  /** blake2b-256 of the Tx3 template the bot builds from (hex). */
  template: string;
  schedule: Schedule;
  fee: bigint;
  turns: Turns | null;
  owed: bigint;
};

export type Roster = {
  operators: string[];
  turnLength: bigint;
  penalty: bigint;
  ownerShare: bigint;
};

export const outRefToData = (r: OutRef): Data => mConStr0([r.txHash, r.outputIndex]);

export function anchorToData(a: Anchor): Data {
  if (a.kind === "token") return mConStr0([a.policy, a.name]);
  if (a.kind === "ref") return mConStr1([outRefToData(a.ref)]);
  return mConStr2([a.out]);
}

export function scheduleToData(s: Schedule): Data {
  return s.kind === "recurring"
    ? mConStr0([s.nextDue, s.interval])
    : mConStr1([s.due]);
}

export function jobDatumToData(d: JobDatum): Data {
  return mConStr0([
    credentialToData(d.owner),
    addressToData(d.refund),
    d.targetScript,
    anchorToData(d.anchor),
    d.actions,
    d.template,
    scheduleToData(d.schedule),
    d.fee,
    d.turns === null
      ? mConStr1([])
      : mConStr0([mConStr0([d.turns.rosterPolicy, d.turns.rosterName, d.turns.grace])]),
    d.owed,
  ]);
}

export const rosterToData = (r: Roster): Data =>
  mConStr0([r.operators, r.turnLength, r.penalty, r.ownerShare]);

// Redeemers.
export const runRedeemer = (targetOut: number | null): Data =>
  mConStr0([targetOut === null ? mConStr1([]) : mConStr0([targetOut])]);
export const topUpRedeemer = (): Data => mConStr1([]);
export const sweepRedeemer = (): Data => mConStr2([]);
export const cancelRedeemer = (): Data => mConStr3([]);
export const createRedeemer = (seed: OutRef): Data => mConStr0([outRefToData(seed)]);
export const burnRedeemer = (): Data => mConStr1([]);

/** `accepted`: names of the turns jobs this operator agreed to run; a bond is slashed only for those. */
export type BondDatum = { operator: string; exitAt: bigint | null; accepted: string[] };
export const bondDatumToData = (b: BondDatum): Data =>
  mConStr0([b.operator, b.exitAt === null ? mConStr1([]) : mConStr0([b.exitAt]), b.accepted]);
export const slashRedeemer = (jobRef: OutRef, out: number): Data =>
  mConStr0([outRefToData(jobRef), out]);
export const exitRedeemer = (out: number): Data => mConStr1([out]);
export const withdrawRedeemer = (): Data => mConStr2([]);
export const acceptRedeemer = (out: number): Data => mConStr3([out]);

/** The job NFT name for a seed: blake2b-256 of the serialised reference. */
export const jobName = (seed: OutRef): string => resolveDataHash(outRefToData(seed));

/** The tag datum that marks a payment as belonging to one job or bond. */
export const tag = (bytes: string): Data => bytes;

// ------------------------------------------------------------------ decode

type J = { constructor?: number | bigint; fields?: J[]; bytes?: string; int?: number | bigint; list?: J[] };

const int = (j: J): bigint => BigInt(j.int as number | bigint);
const bytes = (j: J): string => j.bytes as string;
const con = (j: J): number => Number(j.constructor);

function credentialFrom(j: J): Credential {
  return { kind: con(j) === 0 ? "key" : "script", hash: bytes(j.fields![0]) };
}

/** The payment and stake credentials of an encoded address. */
export type DecodedAddress = { payment: Credential; stake: Credential | null };

function addressFrom(j: J): DecodedAddress {
  const [pay, stake] = j.fields!;
  const s = con(stake) === 0 ? stake.fields![0] : null;
  return {
    payment: credentialFrom(pay),
    stake: s && con(s) === 0 ? credentialFrom(s.fields![0]) : null,
  };
}

export type DecodedJob = Omit<JobDatum, "refund"> & { refund: DecodedAddress };

/** Decode a job datum from its inline CBOR. */
export function decodeJobDatum(cbor: string): DecodedJob {
  const j = deserializeDatum<J>(cbor);
  const f = j.fields!;
  const anchorJ = f[3];
  const anchor: Anchor =
    con(anchorJ) === 0
      ? { kind: "token", policy: bytes(anchorJ.fields![0]), name: bytes(anchorJ.fields![1]) }
      : con(anchorJ) === 1
        ? {
            kind: "ref",
            ref: {
              txHash: bytes(anchorJ.fields![0].fields![0]),
              outputIndex: Number(int(anchorJ.fields![0].fields![1])),
            },
          }
        : { kind: "follow", out: Number(int(anchorJ.fields![0])) };
  const sJ = f[6];
  const schedule: Schedule =
    con(sJ) === 0
      ? { kind: "recurring", nextDue: int(sJ.fields![0]), interval: int(sJ.fields![1]) }
      : { kind: "once", due: int(sJ.fields![0]) };
  const tJ = f[8];
  const turns =
    con(tJ) === 0
      ? {
          rosterPolicy: bytes(tJ.fields![0].fields![0]),
          rosterName: bytes(tJ.fields![0].fields![1]),
          grace: int(tJ.fields![0].fields![2]),
        }
      : null;
  return {
    owner: credentialFrom(f[0]),
    refund: addressFrom(f[1]),
    targetScript: bytes(f[2]),
    anchor,
    actions: f[4].list!.map((x) => Number(int(x))),
    template: bytes(f[5]),
    schedule,
    fee: int(f[7]),
    turns,
    owed: int(f[9]),
  };
}

export function decodeBondDatum(cbor: string): BondDatum {
  const f = deserializeDatum<J>(cbor).fields!;
  return {
    operator: bytes(f[0]),
    exitAt: con(f[1]) === 0 ? int(f[1].fields![0]) : null,
    accepted: (f[2]?.list ?? []).map(bytes),
  };
}

/** `next_due` of a recurring schedule after a run at `now` (mirrors `advance`). */
export function advance(nextDue: bigint, interval: bigint, now: bigint): bigint {
  if (now < nextDue) return nextDue;
  return nextDue + ((now - nextDue) / interval + 1n) * interval;
}

export const dueOf = (s: Schedule): bigint => (s.kind === "recurring" ? s.nextDue : s.due);


/** A `follow` anchor made concrete, given where the job UTxO sits. */
export function resolveAnchor(a: Anchor, jobRef: OutRef): Anchor {
  return a.kind === "follow"
    ? { kind: "ref", ref: { txHash: jobRef.txHash, outputIndex: a.out } }
    : a;
}
