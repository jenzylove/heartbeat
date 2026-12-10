// Parameterised Heartbeat scripts for one deployment, and their addresses.

import {
  applyParamsToScript,
  type Data,
  type PlutusScript,
  pubKeyAddress,
  scriptAddress as jsonScriptAddress,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  serializeRewardAddress,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

import { bundled, findValidator, type Blueprint } from "./blueprint.js";
import type { DecodedAddress } from "./data.js";

export type JobParams = {
  /** bech32 address the protocol cut is paid to. */
  treasury: string;
  /** Protocol cut in basis points of each fee. */
  cutBps: bigint;
  /** The owed cut is paid out only from this amount up. */
  treasuryMin: bigint;
  /** Lovelace kept in a job beyond the next fee. */
  reserve: bigint;
};

export const DEFAULT_JOB_PARAMS = {
  cutBps: 1000n,
  treasuryMin: 1_000_000n,
  reserve: 2_000_000n,
};

const V3 = "V3" as const;

function apply(code: string, params: Data[]): PlutusScript {
  return { code: applyParamsToScript(code, params, "Mesh"), version: V3 };
}

export function scriptHash(s: PlutusScript): string {
  return resolveScriptHash(s.code, s.version);
}

/** Enterprise address of a script (no stake part). */
export function scriptAddress(s: PlutusScript, networkId: 0 | 1): string {
  return serializePlutusScript(s, undefined, networkId).address;
}

/** Reward address of a withdraw-0 script. */
export function rewardAddress(s: PlutusScript, networkId: 0 | 1): string {
  return serializeRewardAddress(scriptHash(s), true, networkId);
}

export class Heartbeat {
  readonly job: PlutusScript;
  readonly jobHash: string;
  readonly jobAddress: string;
  readonly autoApply: PlutusScript;
  readonly autoApplyHash: string;

  constructor(
    readonly params: JobParams,
    readonly networkId: 0 | 1,
    private readonly blueprint: Blueprint = bundled(),
  ) {
    this.job = apply(findValidator(blueprint, "job.spend"), [
      addressToData(params.treasury),
      params.cutBps,
      params.treasuryMin,
      params.reserve,
    ]);
    this.jobHash = scriptHash(this.job);
    this.jobAddress = scriptAddress(this.job, networkId);
    this.autoApply = apply(findValidator(blueprint, "auto_apply.withdraw"), [this.jobHash]);
    this.autoApplyHash = scriptHash(this.autoApply);
  }

  /** The protocol cut of one fee. */
  cut(fee: bigint): bigint {
    return (fee * this.params.cutBps) / 10000n;
  }

  /** A vesting forwarder paying `recipient`. */
  forwarder(recipient: string, feeCap: bigint, vestingHash: string): PlutusScript {
    return apply(findValidator(this.blueprint, "forwarder.withdraw"), [
      addressToData(recipient),
      feeCap,
      vestingHash,
      this.jobHash,
    ]);
  }

  /** The bond script for one roster. */
  bond(
    rosterPolicy: string,
    rosterName: string,
    exitDelay: bigint,
    bondMin: bigint,
  ): PlutusScript {
    return apply(findValidator(this.blueprint, "bond.spend"), [
      this.jobHash,
      rosterPolicy,
      rosterName,
      exitDelay,
      bondMin,
    ]);
  }

  /** bech32 form of a decoded datum address. */
  toBech32(a: DecodedAddress): string {
    const stake = a.stake?.hash;
    const isScriptStake = a.stake?.kind === "script";
    const obj =
      a.payment.kind === "key"
        ? pubKeyAddress(a.payment.hash, stake, isScriptStake)
        : jsonScriptAddress(a.payment.hash, stake, isScriptStake);
    return serializeAddressObj(obj, this.networkId);
  }
}

