// A Heartbeat deployment: the job parameters every job on a network shares,
// and the roster and bond settings its operators take turns under. `cli.ts
// deploy` writes one to deployments/<network>.json; the bot, the frontend and
// the operator commands read it, so they all agree on the same scripts.
// Browser safe: no file access here.

import type { BondConfig } from "./bond.js";
import { bondAddress, bondScript } from "./bond.js";
import type { Roster } from "./data.js";
import { DEFAULT_JOB_PARAMS, Heartbeat, scriptHash } from "./scripts.js";

export type Deployment = {
  network: string;
  networkId: 0 | 1;
  /** The job script's parameters. Lovelace and basis points as strings. */
  params: { treasury: string; cutBps: string; treasuryMin: string; reserve: string };
  job: { hash: string; address: string };
  autoApply: { hash: string };
  /** The roster: a library settings instance whose value is the operator list. */
  roster: {
    policy: string;
    name: string;
    address: string;
    admin: string;
    applyDelay: number;
    operators: string[];
    turnLength: string;
    penalty: string;
    ownerShare: string;
  };
  bonds: { hash: string; address: string; exitDelay: string; bondMin: string };
  createdAt: string;
  txs: Record<string, string>;
};

export function heartbeatOf(d: Deployment): Heartbeat {
  return new Heartbeat(
    {
      treasury: d.params.treasury,
      cutBps: BigInt(d.params.cutBps),
      treasuryMin: BigInt(d.params.treasuryMin),
      reserve: BigInt(d.params.reserve),
    },
    d.networkId,
  );
}

export function bondConfigOf(d: Deployment): BondConfig {
  return {
    rosterPolicy: d.roster.policy,
    rosterName: d.roster.name,
    exitDelay: BigInt(d.bonds.exitDelay),
    bondMin: BigInt(d.bonds.bondMin),
  };
}

export function rosterOf(d: Deployment): Roster {
  return {
    operators: d.roster.operators,
    turnLength: BigInt(d.roster.turnLength),
    penalty: BigInt(d.roster.penalty),
    ownerShare: BigInt(d.roster.ownerShare),
  };
}

/** The record of a new deployment, from what `deploy` launched. */
export function describeDeployment(p: {
  network: string;
  hb: Heartbeat;
  roster: Roster & { policy: string; name: string; address: string; admin: string; applyDelay: number };
  bonds: { exitDelay: bigint; bondMin: bigint };
  txs: Record<string, string>;
}): Deployment {
  const { hb } = p;
  const config: BondConfig = { rosterPolicy: p.roster.policy, rosterName: p.roster.name, ...p.bonds };
  return {
    network: p.network,
    networkId: hb.networkId,
    params: {
      treasury: hb.params.treasury,
      cutBps: (hb.params.cutBps ?? DEFAULT_JOB_PARAMS.cutBps).toString(),
      treasuryMin: (hb.params.treasuryMin ?? DEFAULT_JOB_PARAMS.treasuryMin).toString(),
      reserve: (hb.params.reserve ?? DEFAULT_JOB_PARAMS.reserve).toString(),
    },
    job: { hash: hb.jobHash, address: hb.jobAddress },
    autoApply: { hash: hb.autoApplyHash },
    roster: {
      policy: p.roster.policy,
      name: p.roster.name,
      address: p.roster.address,
      admin: p.roster.admin,
      applyDelay: p.roster.applyDelay,
      operators: p.roster.operators,
      turnLength: p.roster.turnLength.toString(),
      penalty: p.roster.penalty.toString(),
      ownerShare: p.roster.ownerShare.toString(),
    },
    bonds: {
      hash: scriptHash(bondScript(hb, config)),
      address: bondAddress(hb, config),
      exitDelay: p.bonds.exitDelay.toString(),
      bondMin: p.bonds.bondMin.toString(),
    },
    createdAt: new Date().toISOString(),
    txs: p.txs,
  };
}
