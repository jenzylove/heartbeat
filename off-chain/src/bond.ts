// Bonds (spec/heartbeat.md section 7). Each roster operator locks lovelace at
// the bond script of its roster. When a job in turns mode is run after its
// grace window, the bond of the operator who was on turn is slashed in that
// same run: `owner_share`% of the penalty goes to the job's refund address,
// tagged with the bond's output reference, and the late runner keeps the
// rest. A bond is slashed only for jobs its operator accepted (Accept). An
// operator leaves with Exit, then Withdraw after `exit_delay`.

import { guard, output, type PartEntry, spend, type UTxO, validity } from "@meshsdk/core";

import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";

import {
  acceptRedeemer,
  bondDatumToData,
  type BondDatum,
  decodeBondDatum,
  exitRedeemer,
  outRefToData,
  type Roster,
  slashRedeemer,
  withdrawRedeemer,
} from "./data.js";
import type { Job } from "./job.js";
import { type Heartbeat, scriptAddress } from "./scripts.js";

/** The bond script's parameters for one roster. */
export type BondConfig = {
  rosterPolicy: string;
  rosterName: string;
  /** Ms between Exit and Withdraw. */
  exitDelay: bigint;
  /** A bond left with less than this after a slash is closed out. */
  bondMin: bigint;
};

export function bondScript(hb: Heartbeat, c: BondConfig) {
  return hb.bond(c.rosterPolicy, c.rosterName, c.exitDelay, c.bondMin);
}

export function bondAddress(hb: Heartbeat, c: BondConfig): string {
  return scriptAddress(bondScript(hb, c), hb.networkId);
}

const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

/** Lock a bond for `operator` (a key hash). */
export function lockBondParts(hb: Heartbeat, c: BondConfig, operator: string, lovelace: bigint): PartEntry[] {
  if (lovelace < c.bondMin) throw new Error("A bond starts at bond_min or more");
  const datum: BondDatum = { operator, exitAt: null, accepted: [] };
  return [
    output({
      address: bondAddress(hb, c),
      value: { lovelace },
      datum: { type: "inline", data: bondDatumToData(datum) },
      label: "bond",
    }),
  ];
}

/** The bonds at the roster's bond address, with their datums. */
export function readBonds(hb: Heartbeat, c: BondConfig, utxos: UTxO[]): { utxo: UTxO; datum: BondDatum }[] {
  const address = bondAddress(hb, c);
  const out: { utxo: UTxO; datum: BondDatum }[] = [];
  for (const u of utxos) {
    if (u.output.address !== address || !u.output.plutusData) continue;
    try {
      out.push({ utxo: u, datum: decodeBondDatum(u.output.plutusData) });
    } catch {
      // Not a bond datum: nobody can spend it as a bond.
    }
  }
  return out;
}

/** The penalty a slash takes from a bond of `bond` lovelace, and the owner's part. */
export function penaltyOf(roster: Roster, bond: bigint): { take: bigint; toOwner: bigint } {
  const take = roster.penalty > bond ? bond : roster.penalty;
  return { take, toOwner: (take * roster.ownerShare) / 100n };
}

/**
 * Slash the bond of the operator who missed `job`'s turn. Goes in the same
 * transaction as the job's late run, which must carry the roster as a
 * reference input (runParts with `roster`). The late runner keeps what the
 * owner does not get, as change.
 */
export function slashParts(
  hb: Heartbeat,
  c: BondConfig,
  p: { bond: UTxO; job: Job; roster: Roster; refund: string; label?: string },
): PartEntry[] {
  const bond = lovelaceOf(p.bond);
  const datum = decodeBondDatum(p.bond.output.plutusData!);
  const { take, toOwner } = penaltyOf(p.roster, bond);
  const left = bond - take;
  const label = p.label ?? "bond";
  const continues = left >= c.bondMin;
  if (!datum.accepted.includes(p.job.name)) throw new Error("This operator never accepted that job, so its bond cannot be slashed for it");
  return [
    spend.plutus({
      utxo: p.bond,
      script: bondScript(hb, c),
      datum: "inline",
      redeemer: {
        // `out` names the continuation; a closed out bond has none, so any
        // index no other slash names will do.
        data: (tx) => slashRedeemer(p.job.utxo.input, continues ? tx.output(label) : 0),
      },
    }),
    continues &&
      output({
        address: p.bond.output.address,
        value: { lovelace: left },
        datum: { type: "inline", data: bondDatumToData(datum) },
        label,
      }),
    // A closed out bond's remainder goes back to its operator (key address, no stake).
    !continues &&
      left > 0n &&
      output({
        address: operatorAddress(datum.operator, hb.networkId),
        value: { lovelace: left < 1_000_000n ? 1_000_000n : left },
        datum: { type: "inline", data: outRefToData(p.bond.input) },
        label: `${label}-back`,
      }),
    toOwner > 0n &&
      output({
        address: p.refund,
        value: { lovelace: toOwner < 1_000_000n ? 1_000_000n : toOwner },
        datum: { type: "inline", data: outRefToData(p.bond.input) },
        label: `${label}-owner`,
      }),
  ].filter(Boolean) as PartEntry[];
}

/** Start leaving: the bond can be withdrawn `exitDelay` after `until`. */
export function exitParts(
  hb: Heartbeat,
  c: BondConfig,
  p: { bond: UTxO; now: number; until: number },
): PartEntry[] {
  const datum = decodeBondDatum(p.bond.output.plutusData!);
  if (datum.exitAt !== null) throw new Error("This bond is already leaving");
  const exitAt = BigInt(p.until) + c.exitDelay;
  return [
    spend.plutus({
      utxo: p.bond,
      script: bondScript(hb, c),
      datum: "inline",
      redeemer: { data: (tx) => exitRedeemer(tx.output("bond-exit")) },
    }),
    output({
      address: p.bond.output.address,
      value: { lovelace: lovelaceOf(p.bond) },
      datum: { type: "inline", data: bondDatumToData({ ...datum, exitAt }) },
      label: "bond-exit",
    }),
    guard.pubKey({ keyHash: datum.operator }),
    validity({ from: p.now, until: p.until }),
  ];
}

/** The enterprise address of an operator key, where a closed out bond's remainder goes. */
export function operatorAddress(operator: string, networkId: number): string {
  return serializeAddressObj(pubKeyAddress(operator), networkId);
}

/** The operator accepts more turns jobs (by name): only these can ever cost its bond. */
export function acceptParts(hb: Heartbeat, c: BondConfig, p: { bond: UTxO; jobs: string[] }): PartEntry[] {
  const datum = decodeBondDatum(p.bond.output.plutusData!);
  const accepted = [...new Set([...datum.accepted, ...p.jobs])];
  return [
    spend.plutus({
      utxo: p.bond,
      script: bondScript(hb, c),
      datum: "inline",
      redeemer: { data: (tx) => acceptRedeemer(tx.output("bond-accept")) },
    }),
    output({
      address: p.bond.output.address,
      value: { lovelace: lovelaceOf(p.bond) },
      datum: { type: "inline", data: bondDatumToData({ ...datum, accepted }) },
      label: "bond-accept",
    }),
    guard.pubKey({ keyHash: datum.operator }),
  ];
}

/** Take a bond back once its exit time has come. */
export function withdrawBondParts(hb: Heartbeat, c: BondConfig, p: { bond: UTxO; now: number }): PartEntry[] {
  const datum = decodeBondDatum(p.bond.output.plutusData!);
  if (datum.exitAt === null || BigInt(p.now) < datum.exitAt) throw new Error("This bond cannot be withdrawn yet");
  return [
    spend.plutus({
      utxo: p.bond,
      script: bondScript(hb, c),
      datum: "inline",
      redeemer: { data: withdrawRedeemer() },
    }),
    guard.pubKey({ keyHash: datum.operator }),
    validity({ from: p.now }),
  ];
}
