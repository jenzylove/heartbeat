// Turns and bonds on a Yaci devnet (spec/heartbeat.md section 7). Two bonded
// operators share a roster and take turns on a vesting job. Inside the grace
// window only the operator on turn may run it: the other one's bot waits, and
// a run without the right signature is refused. When the operator on turn
// misses the second claim, the other one runs it after the grace window and
// slashes the late operator's bond in the same transaction: half the penalty
// goes to the job's recipient, tagged with the bond, and the runner keeps the
// rest. The slashed operator then leaves with Exit and Withdraw.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeDatum, guard, spend, type UTxO, validity } from "@meshsdk/core";
import { launchParts, SETTINGS_TOKEN_NAME, settingsScript, settingsScriptAddress } from "@contracts-library/meshjs";
import { resolveScriptHash } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import {
  acceptParts,
  type BondConfig,
  bondAddress,
  bondScript,
  exitParts,
  lockBondParts,
  readBonds,
  withdrawBondParts,
} from "./bond.js";
import { Bot, storeAddress } from "./bot.js";
import { resolveAnchor, rosterToData, type Roster, withdrawRedeemer } from "./data.js";
import { onTurn } from "./decode.js";
import { connectDevnet, type Actor } from "./devnet.js";
import { holding, jobNamed, lovelace, split, submit, total } from "./fixtures.devnet.js";
import { onGrid, type Job, runParts } from "./job.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";
import { HEARTBEAT_TEMPLATE_HASH } from "./tx3.js";
import { claimForParts, createVestingJobParts } from "./vesting.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;

(canRun ? describe : describe.skip)("turns and bonds on a devnet", () => {
  it("lets only the operator on turn run inside grace, slashes a missed turn, and lets the bond leave", async () => {
    const net = await connectDevnet(indexerUrl, adminUrl);
    const admin = await net.actor();
    const owner = await net.actor(200);
    const a = await net.actor(150);
    const b = await net.actor(150);
    const treasury = await net.fresh();
    const recipient = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    // The roster: a and b, turns of one interval, a 5 ADA penalty, half to the owner.
    const interval = 60_000;
    const grace = 30_000n;
    await split(net, admin, 2);
    const [seed] = (await admin.wallet.getUtxos()).filter((u) => u.output.amount.length === 1);
    const applyAuth = { kind: "key" as const, hash: admin.keyHash };
    const rosterScript = settingsScript({
      seedUtxo: seed!.input,
      proposeAuth: applyAuth,
      applyAuth,
      applyDelay: 60_000,
      settingsTokenName: SETTINGS_TOKEN_NAME,
    });
    const rosterPolicy = resolveScriptHash(rosterScript.code, "V3");
    const roster: Roster = {
      operators: [a.keyHash, b.keyHash],
      turnLength: BigInt(interval),
      penalty: 5n * ADA,
      ownerShare: 50n,
    };
    await submit(
      net,
      launchParts({
        script: rosterScript,
        seedUtxo: seed!,
        datum: { current: rosterToData(roster), next: null, nextApply: null },
        applyAuth,
        minUtxoLovelace: 3_000_000n,
      }),
      admin,
    );
    const rosterUtxo = (await holding(net, settingsScriptAddress(rosterScript), rosterPolicy + SETTINGS_TOKEN_NAME))!;
    expect(rosterUtxo).toBeDefined();

    // Both operators lock a 20 ADA bond.
    const bonds = { exitDelay: 20_000n, bondMin: 5n * ADA };
    const config: BondConfig = { rosterPolicy, rosterName: SETTINGS_TOKEN_NAME, ...bonds };
    for (const op of [a, b]) await submit(net, lockBondParts(hb, config, op.keyHash, 20n * ADA), op);
    const bondOf = async (op: Actor) =>
      readBonds(hb, config, await net.utxosAt(bondAddress(hb, config))).find((x) => x.datum.operator === op.keyHash);
    expect((await bondOf(a))?.utxo).toBeDefined();
    expect((await bondOf(b))?.utxo).toBeDefined();

    // A vesting job in turns mode: 20 ADA over two intervals.
    const start = (await net.tipTime()) + 30_000;
    const [jobSeed] = await owner.wallet.getUtxos();
    const created = createVestingJobParts(hb, {
      seed: jobSeed!,
      owner: { keyHash: owner.keyHash, address: owner.address },
      recipient: recipient.address,
      vesting: [{ policyId: "", assetName: "", total: 20n * ADA }],
      startTime: start,
      endTime: start + 2 * interval,
      interval,
      fee: 1_500_000n,
      budget: 6_000_000n,
      register: true,
      template: HEARTBEAT_TEMPLATE_HASH,
      turns: { rosterPolicy, rosterName: SETTINGS_TOKEN_NAME, grace },
    });
    await submit(net, created.parts, owner);
    // Both operators accept the job: only an accepted job can cost a bond.
    for (const op of [a, b]) {
      await submit(net, acceptParts(hb, config, { bond: (await bondOf(op))!.utxo, jobs: [created.name] }), op);
      expect((await bondOf(op))!.datum.accepted).toEqual([created.name]);
    }

    const store = (op: Actor) => storeAddress(op.keyHash, hb.networkId);
    const botFor = (op: Actor) =>
      new Bot({
        hb,
        provider: net.provider,
        builder: net.builder,
        operator: { wallet: op.wallet, address: op.address, keyHash: op.keyHash },
        store: store(op),
        chainTime: net.tipTime,
        bonds,
      });
    const bots = new Map([
      [a.keyHash, botFor(a)],
      [b.keyHash, botFor(b)],
    ]);
    const actorOf = (key: string) => (key === a.keyHash ? a : b);
    const dueOf = (job: Job) => Number(job.datum.schedule.kind === "recurring" ? job.datum.schedule.nextDue : 0n);

    // First claim: inside grace, only the operator on turn runs it.
    const job1 = (await jobNamed(net, hb, created.name))!;
    const due1 = dueOf(job1);
    await net.until(due1);
    const x = actorOf(onTurn(roster, BigInt(due1)));
    const y = x === a ? b : a;

    const waiting = await bots.get(y.keyHash)!.tick();
    expect(waiting.ran).toHaveLength(0);
    expect(waiting.skipped.find((s) => s.job === created.name)?.reason).toBe("another operator's turn");

    // The off turn operator tries anyway, without a signature and with its
    // own: the job refuses both.
    const anchor = resolveAnchor(job1.datum.anchor, job1.utxo.input);
    if (anchor.kind !== "ref") throw new Error("vesting jobs follow a position");
    const target = (await net.provider.fetchUTxOs(anchor.ref.txHash, anchor.ref.outputIndex))[0]!;
    for (const operatorKey of [undefined, y.keyHash]) {
      const now = onGrid(net.builder, await net.tipTime(), due1);
      const claim = claimForParts(hb, target, recipient.address, now);
      const run = runParts(hb, {
        job: job1,
        now,
        targetOut: claim.continuation ? { label: claim.continuation, index: 0 } : null,
        roster: rosterUtxo,
        operatorKey,
      });
      await expect(
        (async () => {
          const tx = await net.builder.build([claim.parts, run.parts], { payer: y.wallet });
          await tx.sign();
          return tx.submit();
        })(),
      ).rejects.toThrow();
    }

    const onTime = await bots.get(x.keyHash)!.tick();
    expect(onTime.failed).toEqual([]);
    expect(onTime.ran).toHaveLength(1);
    expect(onTime.ran[0]!.slashed).toBeUndefined();

    // Second claim: the operator on turn misses it. After grace the other
    // one runs it and slashes the missed turn's bond.
    const job2 = (await jobNamed(net, hb, created.name))!;
    const due2 = dueOf(job2);
    const late = actorOf(onTurn(roster, BigInt(due2)));
    const runner = late === a ? b : a;
    const lateBond = (await bondOf(late))!;
    const runnerBefore = total(await net.utxosAt(runner.address));

    await net.until(due2);
    const early = await bots.get(runner.keyHash)!.tick();
    expect(early.ran).toHaveLength(0);
    await net.until(due2 + Number(grace) + 2_000);
    const slashed = await bots.get(runner.keyHash)!.tick();
    expect(slashed.failed).toEqual([]);
    expect(slashed.ran).toHaveLength(1);
    expect(slashed.ran[0]!.slashed).toBe(`${lateBond.utxo.input.txHash}#${lateBond.utxo.input.outputIndex}`);
    console.log(`slash run: fee ${slashed.ran[0]!.fee} lovelace, ${slashed.ran[0]!.size} bytes`);

    // The late operator's bond lost the 5 ADA penalty and stays bonded.
    const after = (await bondOf(late))!;
    expect(lovelace(after.utxo)).toBe(15n * ADA);
    expect(after.datum.exitAt).toBeNull();
    // The other bond is untouched.
    expect(lovelace((await bondOf(runner))!.utxo)).toBe(20n * ADA);
    // Half the penalty reached the job's recipient, tagged with the bond.
    const tagged = (await net.utxosAt(recipient.address)).filter((u: UTxO) => {
      if (!u.output.plutusData) return false;
      const d = deserializeDatum(u.output.plutusData) as { fields?: { bytes?: string; int?: number | bigint }[] };
      return (
        d.fields?.[0]?.bytes === lateBond.utxo.input.txHash &&
        Number(d.fields?.[1]?.int) === lateBond.utxo.input.outputIndex
      );
    });
    expect(tagged).toHaveLength(1);
    expect(lovelace(tagged[0]!)).toBe(2_500_000n);
    // The runner earned the job fee and the rest of the penalty, more than it paid.
    expect(total(await net.utxosAt(runner.address)) + total(await net.utxosAt(store(runner)))).toBeGreaterThan(
      runnerBefore,
    );
    // The job paid out in full and closed.
    expect(await jobNamed(net, hb, created.name)).toBeNull();
    expect(total(await net.utxosAt(recipient.address))).toBeGreaterThanOrEqual(22_500_000n);

    // The slashed operator leaves: Exit, then Withdraw after the delay.
    const now = onGrid(net.builder, await net.tipTime(), 0);
    const until = now + 40_000;
    await submit(net, exitParts(hb, config, { bond: after.utxo, now, until }), late);
    const leaving = (await bondOf(late))!;
    expect(leaving.datum.exitAt).toBe(BigInt(until) + bonds.exitDelay);
    // Withdrawing before the exit time is refused by the bond script.
    await expect(
      (async () => {
        const tx = await net.builder.build(
          [
            spend.plutus({
              utxo: leaving.utxo,
              script: bondScript(hb, config),
              datum: "inline",
              redeemer: { data: withdrawRedeemer() },
            }),
            guard.pubKey({ keyHash: late.keyHash }),
            validity({ from: onGrid(net.builder, await net.tipTime(), 0) }),
          ],
          { payer: late.wallet },
        );
        await tx.sign();
        return tx.submit();
      })(),
    ).rejects.toThrow();
    await net.until(Number(leaving.datum.exitAt));
    const lateBefore = total(await net.utxosAt(late.address));
    await submit(
      net,
      withdrawBondParts(hb, config, { bond: leaving.utxo, now: onGrid(net.builder, await net.tipTime(), 0) }),
      late,
    );
    expect(await bondOf(late)).toBeUndefined();
    expect(total(await net.utxosAt(late.address))).toBeGreaterThan(lateBefore + 14n * ADA);
  }, 900_000);
});
