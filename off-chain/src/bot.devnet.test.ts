// The operator bot on a Yaci devnet. Six vesting jobs for two recipients come
// due together: the bot runs five in one transaction and the sixth alone,
// twice, until every job has paid out and closed. A roster change waits on
// its delay, and the bot finds the roster by the job's target script hash and
// applies it. A job naming an unknown template is left alone.
//
// It prints the fee and size of each run, the numbers behind
// docs/spikes/grouping.md.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { output } from "@meshsdk/core";
import { registerWithdrawalScript } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { Bot, storeAddress, type Run, verifyTemplates } from "./bot.js";
import { connectDevnet } from "./devnet.js";
import { expectApplied, jobNamed, setupRosterChange, submit, total } from "./fixtures.devnet.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";
import { HEARTBEAT_TEMPLATE_HASH } from "./tx3.js";
import { createVestingJobParts } from "./vesting.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const perJob = (r: Run) => `${r.jobs.length} job(s): fee ${r.fee} lovelace, ${r.size} bytes, ${r.fee / BigInt(r.jobs.length)} lovelace a job`;

(canRun ? describe : describe.skip)("the operator bot on a devnet", () => {
  it("runs due vesting jobs in groups, applies a roster change, and skips unknown templates", async () => {
    verifyTemplates();
    const net = await connectDevnet(indexerUrl, adminUrl);
    const owner = await net.actor(500);
    const admin = await net.actor();
    const operator = await net.actor(200);
    const treasury = await net.fresh();
    const recipients = [await net.fresh(), await net.fresh()];
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    // Seeds for seven jobs, one transaction each.
    await submit(
      net,
      Array.from({ length: 7 }, () => output({ address: owner.address, value: { lovelace: 40_000_000n } })),
      owner,
    );
    const seeds = (await owner.wallet.getUtxos()).filter(
      (u) => u.output.amount.length === 1 && u.output.amount[0]!.quantity === "40000000",
    );
    expect(seeds.length).toBeGreaterThanOrEqual(7);

    // Six vesting jobs: 10 ADA each over two intervals, three per recipient.
    const interval = 40_000;
    const start = (await net.tipTime()) + 50_000;
    const names: string[] = [];
    for (let i = 0; i < 6; i++) {
      const recipient = recipients[i % 2]!;
      const created = createVestingJobParts(hb, {
        seed: seeds[i]!,
        owner: { keyHash: owner.keyHash, address: owner.address },
        recipient: recipient.address,
        vesting: [{ policyId: "", assetName: "", total: 10_000_000n }],
        startTime: start,
        endTime: start + 2 * interval,
        interval,
        fee: 1_500_000n,
        budget: 6_000_000n,
        register: i < 2,
        template: HEARTBEAT_TEMPLATE_HASH,
      });
      await submit(net, created.parts, owner);
      names.push(created.name);
    }
    // One more, naming a template no bot knows.
    const stray = createVestingJobParts(hb, {
      seed: seeds[6]!,
      owner: { keyHash: owner.keyHash, address: owner.address },
      recipient: recipients[0]!.address,
      vesting: [{ policyId: "", assetName: "", total: 5_000_000n }],
      startTime: start,
      endTime: start + interval,
      interval,
      fee: 1_500_000n,
      budget: 4_000_000n,
      register: false,
      template: "00".repeat(32),
    });
    await submit(net, stray.parts, owner);

    // A roster change for the bot to apply.
    await submit(net, [registerWithdrawalScript(hb.autoApply)], admin);
    const roster = await setupRosterChange(
      net,
      hb,
      admin,
      operator,
      { scriptCbor: hb.autoApply.code },
      HEARTBEAT_TEMPLATE_HASH,
    );
    expect(await jobNamed(net, hb, roster.jobName)).not.toBeNull();

    const lines: string[] = [];
    const bot = new Bot({
      hb,
      provider: net.provider,
      builder: net.builder,
      operator: { wallet: operator.wallet, address: operator.address, keyHash: operator.keyHash },
      store: storeAddress(operator.keyHash, hb.networkId),
      chainTime: net.tipTime,
      log: (l) => lines.push(l),
    });

    // Before anything is due, nothing runs.
    const early = await bot.tick();
    expect(early.ran).toHaveLength(0);
    expect(early.skipped.find((s) => s.job === stray.name)?.reason).toBe("unknown template");

    const before = total(await net.utxosAt(operator.address));
    const runs: Run[] = [];
    for (const round of [1, 2]) {
      await net.until(start + round * interval);
      const report = await bot.tick();
      for (const l of lines.splice(0)) if (l.startsWith("failed") || l.startsWith("group")) console.log(l);
      expect(report.failed).toEqual([]);
      runs.push(...report.ran);
      const vesting = report.ran.filter((r) => r.kind === "vesting");
      expect(vesting.map((r) => r.jobs.length).sort()).toEqual([1, 5]);
      expect(report.skipped.find((s) => s.job === stray.name)?.reason).toBe("unknown template");
    }

    // The roster change was applied by the bot, which found the roster
    // script by the job's target hash.
    if (await jobNamed(net, hb, roster.jobName)) {
      await net.until(roster.proposed.nextApply!);
      runs.push(...(await bot.tick()).ran);
    }
    expect(runs.filter((r) => r.kind === "settings")).toHaveLength(1);
    expectApplied((await roster.target())!.output.plutusData!, [operator.keyHash, admin.keyHash]);
    expect(await jobNamed(net, hb, roster.jobName)).toBeNull();

    // Every vesting job paid out and closed; the stray one is untouched.
    for (const name of names) expect(await jobNamed(net, hb, name)).toBeNull();
    expect(await jobNamed(net, hb, stray.name)).not.toBeNull();
    for (const r of recipients) expect(total(await net.utxosAt(r.address))).toBeGreaterThanOrEqual(30_000_000n);
    // The operator is ahead, counting the reference copies it keeps at its store.
    const store = storeAddress(operator.keyHash, hb.networkId);
    expect(total(await net.utxosAt(operator.address)) + total(await net.utxosAt(store))).toBeGreaterThan(before);
    for (const r of runs) console.log(`${r.kind} via ${r.via}: ${perJob(r)}`);
  }, 900_000);
});
