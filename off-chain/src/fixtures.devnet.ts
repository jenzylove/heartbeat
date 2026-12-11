// Shared devnet setups for the library job tests: a DAO proposal in Draft with
// a job for each of its three steps, and a roster settings change waiting on
// its delay with a job to apply it. The MeshJS tests (library.devnet.test.ts,
// on Yaci) and the Tx3 tests (tx3.devnet.test.ts, on Dolos) both use them, so
// both run the same jobs against the same targets.

import { deepStrictEqual, strictEqual } from "node:assert";

import {
  applyCborEncoding,
  deserializeDatum,
  mConStr0,
  mint,
  output,
  type PlutusScript,
  resolveScriptHash,
  type UTxO,
} from "@meshsdk/core";
import {
  createProposalParts,
  createStakePositionParts,
  type DaoSettings,
  daoSettingsToData,
  launchParts,
  nftNameFromRef,
  type ProposalDatum,
  proposalScript,
  proposalScriptAddress,
  proposeParts,
  type ScriptAuthorizer,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  settingsScript,
  settingsScriptAddress,
  stakeScript,
  stakeScriptAddress,
  voteScript,
} from "@contracts-library/meshjs";

import { rosterToData, type Roster } from "./data.js";
import type { Actor, Devnet } from "./devnet.js";
import { createJobParts, type Job, onGrid, readJob } from "./job.js";
import { DAO_STEPS, type DaoStep, daoStepJob, settingsApplyJob } from "./library.js";
import type { Heartbeat } from "./scripts.js";

type Net = Omit<Devnet, "actor" | "fresh">;

// An always-true minting policy, from the library's own devnet fixtures, so
// the test can mint the DAO's stake token.
const ALWAYS_TRUE: PlutusScript = {
  code: applyCborEncoding("5101010023259800a518a4d136564004ae69"),
  version: "V3",
};
const STAKE_NAME = "7374616b65"; // "stake"
export const TEMPLATE = "00".repeat(32);

/**
 * How far apart the setups' times are. A devnet makes a block every second;
 * preprod every 20 s or so, and its tip lags the clock, so a validity window
 * or a stage has to be minutes long there.
 */
export type Pace = {
  /** From the tip to a proposal's start, and a proposal transaction's window. */
  lead: number;
  draft: number;
  voting: number;
  tally: number;
  /** A roster change's apply delay and its propose window. */
  applyDelay: number;
  ttl: number;
};
export const DEVNET_PACE: Pace = { lead: 10_000, draft: 40_000, voting: 20_000, tally: 20_000, applyDelay: 15_000, ttl: 20_000 };
export const PREPROD_PACE: Pace = { lead: 240_000, draft: 360_000, voting: 300_000, tally: 300_000, applyDelay: 240_000, ttl: 240_000 };
export const FEE = 2_000_000n;
export const BUDGET = 5_000_000n;

export const lovelace = (u: UTxO) =>
  BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
export const total = (us: UTxO[]) => us.reduce((s, u) => s + lovelace(u), 0n);

export async function submit(net: Net, parts: Parameters<Devnet["builder"]["build"]>[0], payer: Actor) {
  const tx = await net.builder.build(parts, { payer: payer.wallet });
  await tx.sign();
  await tx.submit();
  await net.confirmed(tx.txHash);
  return tx;
}

/** The UTxO at `address` holding `unit`. */
export async function holding(net: Net, address: string, unit: string): Promise<UTxO | undefined> {
  return (await net.utxosAt(address)).find((u) => u.output.amount.some((a) => a.unit === unit));
}

export async function jobNamed(net: Net, hb: Heartbeat, name: string): Promise<Job | null> {
  const u = await holding(net, hb.jobAddress, hb.jobHash + name);
  return u ? readJob(hb, u) : null;
}

/** Split a wallet's funds into `n` UTxOs, so it has seeds for several NFTs. */
export async function split(net: Net, who: Actor, n: number) {
  await submit(
    net,
    Array.from({ length: n }, () => output({ address: who.address, value: { lovelace: 20_000_000n } })),
    who,
  );
}

export type DaoFixture = {
  proposal: PlutusScript;
  proposalPolicy: string;
  name: string;
  datum: ProposalDatum;
  /** One job per step, in DAO_STEPS order. */
  jobs: { step: DaoStep; name: string }[];
  /** The proposal UTxO as it stands now. */
  target(): Promise<UTxO | undefined>;
};

/** A DAO whose member opened a proposal with enough stake to be accepted, and
 * scheduled one job for each step (accept, end voting, end). */
export async function setupDaoProposal(
  net: Net,
  hb: Heartbeat,
  admin: Actor,
  member: Actor,
  template = TEMPLATE,
  pace: Pace = DEVNET_PACE,
): Promise<DaoFixture> {
  // The DAO: its stake token, its settings instance and its three scripts.
  const stakePolicy = resolveScriptHash(ALWAYS_TRUE.code, "V3");
  await submit(
    net,
    [mint.plutus({ script: ALWAYS_TRUE, redeemer: { data: mConStr0([]) }, assets: { [STAKE_NAME]: 1_000_000n } })],
    member,
  );
  const [settingsSeed] = await admin.wallet.getUtxos();
  const settings = settingsScript({
    seedUtxo: settingsSeed!.input,
    proposeAuth: { kind: "key", hash: admin.keyHash },
    applyAuth: { kind: "key", hash: admin.keyHash },
    applyDelay: 4_000,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsPolicy = resolveScriptHash(settings.code, "V3");
  const daoParams = {
    stakeTokenPolicy: stakePolicy,
    stakeTokenName: STAKE_NAME,
    settingsPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
  const stake = stakeScript(daoParams);
  const proposal = proposalScript(daoParams);
  const proposalPolicy = resolveScriptHash(proposal.code, "V3");
  const timings = { draftLength: pace.draft, votingLength: pace.voting, tallyLength: pace.tally };
  const thresholds = { create: 100_000n, cosign: 50_000n, accept: 100_000n, vote: 10_000n, execute: 200_000n };
  const dao: DaoSettings = {
    thresholds,
    timings,
    stakeValidator: resolveScriptHash(stake.code, "V3"),
    proposalValidator: proposalPolicy,
    voteValidator: resolveScriptHash(voteScript(daoParams).code, "V3"),
  };
  await submit(
    net,
    launchParts({
      script: settings,
      seedUtxo: settingsSeed!,
      datum: { current: daoSettingsToData(dao), next: null, nextApply: null },
      applyAuth: { kind: "key", hash: admin.keyHash },
      minUtxoLovelace: 5_000_000n,
    }),
    admin,
  );
  const settingsUtxo = (await holding(net, settingsScriptAddress(settings), settingsPolicy + SETTINGS_TOKEN_NAME))!;

  // A member stakes and opens a proposal with enough stake to be accepted.
  await split(net, member, 4);
  const memberUtxos = await member.wallet.getUtxos();
  const stakeSeed = memberUtxos.find((u) => u.output.amount.length === 1)!;
  const unit = stakePolicy + STAKE_NAME;
  const staked = await submit(
    net,
    createStakePositionParts({
      script: stake,
      seedUtxo: stakeSeed,
      owner: { keyHash: member.keyHash },
      datum: { owner: { kind: "key", hash: member.keyHash }, delegatee: null, locks: [] },
      stakedTokens: [{ unit, quantity: thresholds.create.toString() }],
    }),
    member,
  );
  const stakeUtxo = (await net.utxosAt(stakeScriptAddress(stake))).find((u) => u.input.txHash === staked.txHash)!;
  const validFrom = onGrid(net.builder, await net.tipTime(), 0);
  const startTime = validFrom + pace.lead;
  const name = nftNameFromRef(stakeUtxo.input);
  const datum: ProposalDatum = {
    thresholds,
    timingConfig: timings,
    startTime,
    status: { kind: "Draft", cosigningStake: thresholds.create },
    results: [stakePolicy],
  };
  await submit(
    net,
    createProposalParts({
      proposalScript: proposal,
      stakeScript: stake,
      stakeUtxo,
      stakeDatum: {
        owner: { kind: "key", hash: member.keyHash },
        delegatee: null,
        locks: [{ proposalId: name, unlockTime: startTime + timings.draftLength, stake: thresholds.create }],
      },
      settingsUtxo,
      proposalDatum: datum,
      validFrom,
      validUntil: startTime,
    }),
    member,
  );

  // The member schedules the three steps, one job each. A job's mint
  // redeemer names its seed, so each job is created in its own transaction.
  const seeds = (await member.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
  if (seeds.length < 3) throw new Error("not enough seeds for the DAO jobs");
  const base = { owner: { kind: "key" as const, hash: member.keyHash }, refund: member.address, fee: FEE, template };
  const jobs: DaoFixture["jobs"] = [];
  for (const [i, step] of DAO_STEPS.entries()) {
    const j = createJobParts(hb, {
      seed: seeds[i]!,
      budget: BUDGET,
      datum: daoStepJob(base, { policy: proposalPolicy, name, datum }, step),
      label: `job-${step}`,
    });
    await submit(net, j.parts, member);
    jobs.push({ step, name: j.name });
  }
  return {
    proposal,
    proposalPolicy,
    name,
    datum,
    jobs,
    target: () => holding(net, proposalScriptAddress(proposal), proposalPolicy + name),
  };
}

export type RosterFixture = {
  roster: PlutusScript;
  first: Roster;
  second: Roster;
  proposed: SettingsDatum;
  jobName: string;
  target(): Promise<UTxO | undefined>;
};

/** A roster whose apply is authorized by auto_apply (anyone, after the delay),
 * a proposal adding `admin` as a second operator, and a job to apply it.
 * `authorizer` supplies auto_apply (inline or by reference) at launch. */
export async function setupRosterChange(
  net: Net,
  hb: Heartbeat,
  admin: Actor,
  operator: Actor,
  authorizer: ScriptAuthorizer,
  template = TEMPLATE,
  pace: Pace = DEVNET_PACE,
): Promise<RosterFixture> {
  const applyAuth = { kind: "script" as const, hash: hb.autoApplyHash };
  await split(net, admin, 3);
  const [seed] = (await admin.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
  const applyDelay = pace.applyDelay;
  const roster = settingsScript({
    seedUtxo: seed!.input,
    proposeAuth: { kind: "key", hash: admin.keyHash },
    applyAuth,
    applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const rosterPolicy = resolveScriptHash(roster.code, "V3");
  const rosterAddress = settingsScriptAddress(roster);
  const rosterUnit = rosterPolicy + SETTINGS_TOKEN_NAME;
  const first: Roster = { operators: [operator.keyHash], turnLength: 60_000n, penalty: 5_000_000n, ownerShare: 50n };
  await submit(
    net,
    launchParts({
      script: roster,
      seedUtxo: seed!,
      datum: { current: rosterToData(first), next: null, nextApply: null },
      applyAuth,
      authorizer,
      minUtxoLovelace: 3_000_000n,
    }),
    admin,
  );

  // The admin proposes adding a second operator.
  const second: Roster = { ...first, operators: [operator.keyHash, admin.keyHash] };
  const validFrom = onGrid(net.builder, await net.tipTime(), 0);
  const launched: SettingsDatum = { current: rosterToData(first), next: null, nextApply: null };
  await submit(
    net,
    proposeParts({
      script: roster,
      settingsUtxo: (await holding(net, rosterAddress, rosterUnit))!,
      datum: launched,
      newValue: rosterToData(second),
      validFrom,
      proposeAuth: { kind: "key", hash: admin.keyHash },
      applyDelay,
      ttlMs: pace.ttl,
    }),
    admin,
  );
  const proposed: SettingsDatum = {
    current: rosterToData(first),
    next: rosterToData(second),
    nextApply: validFrom + pace.ttl + applyDelay,
  };

  // The admin pays a job to apply it when the delay is over.
  const [jobSeed] = (await admin.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
  const job = createJobParts(hb, {
    seed: jobSeed!,
    budget: BUDGET,
    datum: settingsApplyJob(
      { owner: { kind: "key", hash: admin.keyHash }, refund: admin.address, fee: FEE, template },
      { policy: rosterPolicy, datum: proposed },
    ),
  });
  await submit(net, job.parts, admin);
  return { roster, first, second, proposed, jobName: job.name, target: () => holding(net, rosterAddress, rosterUnit) };
}

/** The roster datum lists `operators` and has nothing pending. */
export function expectApplied(plutusData: string, operators: string[]) {
  const d = deserializeDatum(plutusData) as {
    fields: [{ fields: [{ list: { bytes: string }[] }] }, { constructor: number | bigint }];
  };
  // node:assert, so scripts outside Vitest (frontend/scripts) can use the fixtures.
  deepStrictEqual(
    d.fields[0].fields[0].list.map((b) => b.bytes),
    operators,
  );
  strictEqual(Number(d.fields[1].constructor), 1);
}
