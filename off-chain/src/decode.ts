// Readers for library datums found on chain, and a converter from Mesh's JSON
// form of Plutus data back to the `Data` its builders take.

import { type Data, deserializeDatum, mConStr } from "@meshsdk/core";
import type { ProposalDatum, SettingsDatum } from "@contracts-library/meshjs";

import type { Roster } from "./data.js";

/** Mesh's JSON form of Plutus data. Every key is optional, as one value
 * carries exactly one of them. */
type Json = {
  constructor?: bigint | number;
  fields?: Json[];
  int?: bigint | number;
  bytes?: string;
  list?: Json[];
  map?: { k: Json; v: Json }[];
};

const has = (j: Json, key: keyof Json) => Object.prototype.hasOwnProperty.call(j, key);

/** Mesh's JSON form of Plutus data, as `deserializeDatum` returns it, to `Data`. */
export function toData(j: Json): Data {
  if (has(j, "fields")) return mConStr(Number(j.constructor), j.fields!.map(toData));
  if (has(j, "int")) return BigInt(j.int!);
  if (has(j, "bytes")) return j.bytes!;
  if (has(j, "list")) return j.list!.map(toData);
  if (has(j, "map")) return new Map(j.map!.map(({ k, v }) => [toData(k), toData(v)]));
  throw new Error("Not Plutus data");
}

const con = (j: Json) => {
  if (!has(j, "fields")) throw new Error("Expected a constructor");
  return { ix: Number(j.constructor), fields: j.fields! };
};
const int = (j: Json) => {
  if (!has(j, "int")) throw new Error("Expected an integer");
  return BigInt(j.int!);
};
const bytes = (j: Json) => {
  if (!has(j, "bytes")) throw new Error("Expected bytes");
  return j.bytes!;
};
const list = (j: Json) => {
  if (!has(j, "list")) throw new Error("Expected a list");
  return j.list!;
};
const option = <T>(j: Json, f: (v: Json) => T): T | null => {
  const c = con(j);
  return c.ix === 0 ? f(c.fields[0]!) : null;
};

export function decodeProposalDatum(cbor: string): ProposalDatum {
  const [th, tc, start, status, results] = con(deserializeDatum(cbor) as Json).fields as Json[];
  const t = con(th!).fields.map(int);
  const c = con(tc!).fields.map((x) => Number(int(x)));
  const s = con(status!);
  return {
    thresholds: { create: t[0]!, cosign: t[1]!, accept: t[2]!, vote: t[3]!, execute: t[4]! },
    timingConfig: { draftLength: c[0]!, votingLength: c[1]!, tallyLength: c[2]! },
    startTime: Number(int(start!)),
    status:
      s.ix === 0
        ? { kind: "Draft", cosigningStake: int(s.fields[0]!) }
        : s.ix === 1
          ? { kind: "Voting" }
          : { kind: "Tally", votes: list(s.fields[0]!).map(int) },
    results: list(results!).map(bytes),
  };
}

export function decodeSettingsDatum(cbor: string): SettingsDatum {
  const [current, next, nextApply] = con(deserializeDatum(cbor) as Json).fields as Json[];
  return {
    current: toData(current!),
    next: option(next!, toData),
    nextApply: option(nextApply!, (v) => Number(int(v))),
  };
}

/** The roster held as a settings instance's `current` value. */
export function decodeRoster(cbor: string): Roster {
  const [current] = con(deserializeDatum(cbor) as Json).fields as Json[];
  const [ops, turn, penalty, share] = con(current!).fields as Json[];
  return {
    operators: list(ops!).map(bytes),
    turnLength: int(turn!),
    penalty: int(penalty!),
    ownerShare: int(share!),
  };
}

/** The operator on turn at `at`, as `utils.on_turn` decides it on chain. */
export function onTurn(roster: Roster, at: bigint): string {
  const n = BigInt(roster.operators.length);
  return roster.operators[Number((at / roster.turnLength) % n)]!;
}
