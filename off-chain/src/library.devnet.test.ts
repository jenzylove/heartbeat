// Library jobs on a real local devnet: a DAO proposal moved from Draft to
// ended, and a roster settings change applied after its delay, each step done
// by an operator who is paid by the step's job.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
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
  registerWithdrawalScript,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  settingsScript,
  settingsScriptAddress,
  stakeScript,
  stakeScriptAddress,
  voteScript,
} from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { rosterToData } from "./data.js";
import { type Actor, connectDevnet, type Devnet } from "./devnet.js";
import { createJobParts, type Job, onGrid, readJob, runParts } from "./job.js";
import {
  DAO_STEPS,
  daoStepJob,
  daoStepParts,
  nextProposalDatum,
  settingsApplyJob,
  settingsApplyStepParts,
  stepWindow,
} from "./library.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// An always-true minting policy, from the library's own devnet fixtures, so
// the test can mint the DAO's stake token.
const ALWAYS_TRUE: PlutusScript = {
  code: applyCborEncoding("5101010023259800a518a4d136564004ae69"),
  version: "V3",
};
const STAKE_NAME = "7374616b65"; // "stake"
const TEMPLATE = "00".repeat(32);
const FEE = 2_000_000n;
const BUDGET = 5_000_000n;

const lovelace = (u: UTxO) =>
  BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
const total = (us: UTxO[]) => us.reduce((s, u) => s + lovelace(u), 0n);

async function submit(net: Devnet, parts: Parameters<Devnet["builder"]["build"]>[0], payer: Actor) {
  const tx = await net.builder.build(parts, { payer: payer.wallet });
  await tx.sign();
  await tx.submit();
  await net.confirmed(tx.txHash);
  return tx;
}

/** The UTxO at `address` holding `unit`. */
async function holding(net: Devnet, address: string, unit: string): Promise<UTxO | undefined> {
  return (await net.utxosAt(address)).find((u) => u.output.amount.some((a) => a.unit === unit));
}

async function jobNamed(net: Devnet, hb: Heartbeat, name: string): Promise<Job | null> {
  const u = await holding(net, hb.jobAddress, hb.jobHash + name);
  return u ? readJob(hb, u) : null;
}

/** Split a wallet's funds into `n` UTxOs, so it has seeds for several NFTs. */
async function split(net: Devnet, who: Actor, n: number) {
  await submit(
    net,
    Array.from({ length: n }, () => output({ address: who.address, value: { lovelace: 20_000_000n } })),
    who,
  );
}

(canRun ? describe : describe.skip)("library jobs on a devnet", () => {
  it("moves a DAO proposal from draft to ended, one paid job per step", async () => {
    const net = await connectDevnet(indexerUrl, adminUrl);
    const admin = await net.actor();
    const member = await net.actor();
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    // The DAO: its stake token, its settings instance and its three scripts.
    const stakePolicy = resolveScriptHash(ALWAYS_TRUE.code, "V3");
    await submit(
      net,
      [
        mint.plutus({ script: ALWAYS_TRUE, redeemer: { data: mConStr0([]) }, assets: { [STAKE_NAME]: 1_000_000n } }),
      ],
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
    const timings = { draftLength: 40_000, votingLength: 20_000, tallyLength: 20_000 };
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
    const stakeUtxo = (await net.utxosAt(stakeScriptAddress(stake))).find(
      (u) => u.input.txHash === staked.txHash,
    )!;
    const validFrom = onGrid(net.builder, await net.tipTime(), 0);
    const startTime = validFrom + 10_000;
    const name = nftNameFromRef(stakeUtxo.input);
    let datum: ProposalDatum = {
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
    expect(seeds.length).toBeGreaterThanOrEqual(3);
    const base = {
      owner: { kind: "key" as const, hash: member.keyHash },
      refund: member.address,
      fee: FEE,
      template: TEMPLATE,
    };
    const jobs = DAO_STEPS.map((step, i) =>
      createJobParts(hb, {
        seed: seeds[i]!,
        budget: BUDGET,
        datum: daoStepJob(base, { policy: proposalPolicy, name, datum }, step),
        label: `job-${step}`,
      }),
    );
    for (const j of jobs) await submit(net, j.parts, member);

    // An operator runs each step when it is due, and is paid by its job.
    const before = total(await net.utxosAt(operator.address));
    for (const [i, step] of DAO_STEPS.entries()) {
      const job = (await jobNamed(net, hb, jobs[i]!.name))!;
      expect(job).not.toBeNull();
      const window = stepWindow(step, datum);
      await net.until(window.due);
      const now = onGrid(net.builder, await net.tipTime(), window.due);
      const target = (await holding(net, proposalScriptAddress(proposal), proposalPolicy + name))!;
      await submit(
        net,
        [
          daoStepParts(proposal, target, datum, step, now),
          runParts(hb, { job, now, until: window.until, targetOut: null }).parts,
        ],
        operator,
      );
      expect(await jobNamed(net, hb, jobs[i]!.name)).toBeNull();
      const next = nextProposalDatum(step, datum);
      if (next) datum = next;
    }

    // The proposal is ended (its NFT burned), every job closed, and the
    // operator came out ahead.
    expect(await holding(net, proposalScriptAddress(proposal), proposalPolicy + name)).toBeUndefined();
    expect(total(await net.utxosAt(operator.address))).toBeGreaterThan(before);
  }, 600_000);

  it("applies a roster change once its delay has passed", async () => {
    const net = await connectDevnet(indexerUrl, adminUrl);
    const admin = await net.actor();
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    // auto_apply lets anyone apply, but only through the settings delay.
    await submit(net, [registerWithdrawalScript(hb.autoApply)], admin);
    const applyAuth = { kind: "script" as const, hash: hb.autoApplyHash };
    const authorizer = { scriptCbor: hb.autoApply.code };

    await split(net, admin, 3);
    const [seed] = (await admin.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
    const applyDelay = 15_000;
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
    const first = { operators: [operator.keyHash], turnLength: 60_000n, penalty: 5_000_000n, ownerShare: 50n };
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
    const second = { ...first, operators: [operator.keyHash, admin.keyHash] };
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
        ttlMs: 20_000,
      }),
      admin,
    );
    const proposed: SettingsDatum = {
      current: rosterToData(first),
      next: rosterToData(second),
      nextApply: validFrom + 20_000 + applyDelay,
    };

    // The admin pays a job to apply it when the delay is over.
    const [jobSeed] = (await admin.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
    const job = createJobParts(hb, {
      seed: jobSeed!,
      budget: BUDGET,
      datum: settingsApplyJob(
        { owner: { kind: "key", hash: admin.keyHash }, refund: admin.address, fee: FEE, template: TEMPLATE },
        { policy: rosterPolicy, datum: proposed },
      ),
    });
    await submit(net, job.parts, admin);

    // An operator applies it once due.
    const running = (await jobNamed(net, hb, job.name))!;
    await net.until(proposed.nextApply!);
    const now = onGrid(net.builder, await net.tipTime(), proposed.nextApply!);
    const before = total(await net.utxosAt(operator.address));
    await submit(
      net,
      [
        settingsApplyStepParts(roster, (await holding(net, rosterAddress, rosterUnit))!, proposed, hb.autoApply, now),
        runParts(hb, { job: running, now, targetOut: null }).parts,
      ],
      operator,
    );

    // The roster now lists both operators, nothing is pending, and the job
    // closed after paying the operator.
    const applied = (await holding(net, rosterAddress, rosterUnit))!;
    const d = deserializeDatum(applied.output.plutusData!) as {
      fields: [{ fields: [{ list: { bytes: string }[] }] }, { constructor: number | bigint }];
    };
    expect(d.fields[0].fields[0].list.map((b) => b.bytes)).toEqual([operator.keyHash, admin.keyHash]);
    expect(Number(d.fields[1].constructor)).toBe(1);
    expect(await jobNamed(net, hb, job.name)).toBeNull();
    expect(total(await net.utxosAt(operator.address))).toBeGreaterThan(before);
  }, 600_000);
});
