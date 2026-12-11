// Vesting jobs: a library linear vesting position whose beneficiary is a
// Heartbeat forwarder, claimed by operators for the job's refund address.

import {
  type Asset,
  deserializeDatum,
  output,
  type PartEntry,
  spend,
  type UTxO,

  withdrawal,
  mConStr0,
} from "@meshsdk/core";
import {
  claimRedeemer,
  lockParts,
  registerWithdrawalScript,
  requiredRemainder,
  vestingDatumToData,
  vestingScript,
  type VestingDatum,
} from "@contracts-library/meshjs";

import type { Turns } from "./data.js";
import { createJobParts } from "./job.js";
import type { Heartbeat } from "./scripts.js";
import { scriptHash } from "./scripts.js";

/** Lovelace a forwarder lets an operator keep per run. Zero: the job budget pays. */
export const DEFAULT_FEE_CAP = 0n;

export const VESTING_HASH = scriptHash(vestingScript());

/** Min-ada floor for vesting continuations, as the library's builders use it. */
export const VESTING_MIN_LOVELACE = 1_500_000n;

/**
 * The forwarder of a vesting job pays the job's refund address, so an
 * operator can always re-derive it from the job alone.
 */
export function vestingForwarder(hb: Heartbeat, recipient: string, feeCap = DEFAULT_FEE_CAP) {
  const script = hb.forwarder(recipient, feeCap, VESTING_HASH);
  return { script, hash: scriptHash(script) };
}

type J = { constructor?: number | bigint; fields?: J[]; bytes?: string; int?: number | bigint; list?: J[] };

/** Decode a library vesting datum from inline CBOR. */
export function decodeVestingDatum(cbor: string): VestingDatum {
  const f = deserializeDatum<J>(cbor).fields!;
  const cred = (j: J) => ({
    kind: Number(j.constructor) === 0 ? ("key" as const) : ("script" as const),
    hash: j.fields![0]!.bytes!,
  });
  return {
    beneficiary: cred(f[0]!),
    locker: cred(f[1]!),
    vesting: f[2]!.list!.map((a) => ({
      policyId: a.fields![0]!.bytes!,
      assetName: a.fields![1]!.bytes!,
      total: BigInt(a.fields![2]!.int!),
    })),
    startTime: Number(f[3]!.int),
    endTime: Number(f[4]!.int),
    recoveryTime: Number(f[5]!.int),
  };
}

function unitOf(policyId: string, assetName: string) {
  return policyId === "" ? "lovelace" : policyId + assetName;
}

function sumAssets(list: Asset[]): Map<string, bigint> {
  const m = new Map<string, bigint>();
  for (const a of list) m.set(a.unit, (m.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return m;
}

/** The continuation value of a claim at `now`, or null when all has vested. */
export function remainderValue(datum: VestingDatum, now: number): Asset[] | null {
  const rem = requiredRemainder(datum, now);
  if (rem.length === 0) return null;
  const assets: Asset[] = [];
  let ada = 0n;
  for (const a of rem) {
    if (a.policyId === "") ada = a.total;
    else assets.push({ unit: unitOf(a.policyId, a.assetName), quantity: a.total.toString() });
  }
  assets.unshift({
    unit: "lovelace",
    quantity: (ada < VESTING_MIN_LOVELACE ? VESTING_MIN_LOVELACE : ada).toString(),
  });
  return assets;
}

export type VestingClaim = {
  parts: PartEntry[];
  /** Label of the vesting continuation, or null on the final claim. */
  continuation: string | null;
  /** What the recipient gets. */
  released: Asset[];
};

/**
 * Claim everything vested at `now` from a vesting UTxO owned by a forwarder,
 * and forward it to `recipient`, tagged with the forwarder's hash.
 */
export function claimForParts(
  hb: Heartbeat,
  vestingUtxo: UTxO,
  recipient: string,
  now: number,
  label = "vesting",
): VestingClaim {
  const datum = decodeVestingDatum(vestingUtxo.output.plutusData!);
  const fwd = vestingForwarder(hb, recipient);
  if (datum.beneficiary.kind !== "script" || datum.beneficiary.hash !== fwd.hash) {
    throw new Error("This vesting position does not pay through this job's forwarder");
  }
  const keep = remainderValue(datum, now);
  const have = sumAssets(vestingUtxo.output.amount);
  const kept = sumAssets(keep ?? []);
  const released: Asset[] = [];
  for (const [unit, q] of have) {
    const r = q - (kept.get(unit) ?? 0n);
    if (r > 0n) released.push({ unit, quantity: r.toString() });
  }
  // The recipient output needs its own min-ada; the operator tops it up.
  const lovelace = BigInt(released.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  const toRecipient = released.filter((a) => a.unit !== "lovelace");
  toRecipient.unshift({
    unit: "lovelace",
    quantity: (lovelace < 1_500_000n ? 1_500_000n : lovelace).toString(),
  });

  return {
    continuation: keep ? label : null,
    released,
    parts: [
      spend.plutus({
        utxo: vestingUtxo,
        script: vestingScript(),
        datum: "inline",
        redeemer: { data: claimRedeemer() },
      }),
      keep &&
        output({
          address: vestingUtxo.output.address,
          value: keep,
          datum: { type: "inline", data: vestingDatumToData(datum) },
          label,
        }),
      output({
        address: recipient,
        value: toRecipient,
        datum: { type: "inline", data: fwd.hash },
        label: `${label}-recipient`,
      }),
      withdrawal.plutus({
        script: fwd.script,
        redeemer: { data: mConStr0([]) },
        amount: 0n,
      }),
    ],
  };
}

// ------------------------------------------------------------ create

export type VestingJob = {
  seed: UTxO;
  /** Who funds and may cancel the job and recover the vesting after recovery. */
  owner: { keyHash: string; address: string };
  /** bech32 address that receives each release (the job's refund address). */
  recipient: string;
  /** What vests, e.g. `[{ policyId: "", assetName: "", total: 10_000_000n }]`. */
  vesting: VestingDatum["vesting"];
  startTime: number;
  endTime: number;
  /** Ms between claims. The first claim is due at `startTime + interval`. */
  interval: number;
  fee: bigint;
  budget: bigint;
  /** Register the forwarder's stake credential (needed once per forwarder). */
  register: boolean;
  /** blake2b-256 of the vesting Tx3 template. */
  template: string;
  /** Turns mode: bonded roster operators take turns, see bond.ts. */
  turns?: Turns | null;
};

/**
 * One transaction that locks a vesting position paying through a forwarder,
 * and creates the job that claims it. The vesting output comes first, so the
 * job follows output 0.
 */
export function createVestingJobParts(hb: Heartbeat, p: VestingJob) {
  const fwd = vestingForwarder(hb, p.recipient);
  const datum: VestingDatum = {
    beneficiary: { kind: "script", hash: fwd.hash },
    locker: { kind: "key", hash: p.owner.keyHash },
    vesting: p.vesting,
    startTime: p.startTime,
    endTime: p.endTime,
    recoveryTime: p.endTime + 30 * 24 * 3600 * 1000,
  };
  const job = createJobParts(hb, {
    seed: p.seed,
    budget: p.budget,
    datum: {
      owner: { kind: "key", hash: p.owner.keyHash },
      refund: p.recipient,
      targetScript: VESTING_HASH,
      anchor: { kind: "follow", out: 0 },
      actions: [0],
      template: p.template,
      schedule: {
        kind: "recurring",
        nextDue: BigInt(p.startTime + p.interval),
        interval: BigInt(p.interval),
      },
      fee: p.fee,
      turns: p.turns ?? null,
      owed: 0n,
    },
  });
  return {
    name: job.name,
    forwarder: fwd,
    parts: [
      lockParts({ datum, networkId: hb.networkId }).map((part) =>
        part && typeof part === "object" && "kind" in part && part.kind === "output"
          ? { ...part, label: "vesting" }
          : part,
      ),
      job.parts,
      p.register && registerWithdrawalScript(fwd.script),
    ] as PartEntry[],
  };
}
