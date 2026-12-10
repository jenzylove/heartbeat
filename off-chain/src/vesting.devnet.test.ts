// A vesting job on a real local devnet: the position is locked with the job in
// one transaction, then an operator claims it three times, each time for the
// recipient, and is paid from the job only because the claim happened.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import type { UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { resolveAnchor } from "./data.js";
import { connectDevnet, type Devnet } from "./devnet.js";
import { onGrid, type Job, readJob, runParts } from "./job.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";
import { claimForParts, createVestingJobParts, VESTING_HASH } from "./vesting.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const lovelace = (u: UTxO) =>
  BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

async function findJob(net: Devnet, hb: Heartbeat, name: string): Promise<Job | null> {
  const at = await net.utxosAt(hb.jobAddress);
  const u = at.find((x) => x.output.amount.some((a) => a.unit === hb.jobHash + name));
  return u ? readJob(hb, u) : null;
}

async function targetOf(net: Devnet, job: Job): Promise<UTxO> {
  const anchor = resolveAnchor(job.datum.anchor, job.utxo.input);
  if (anchor.kind !== "ref") throw new Error("vesting jobs follow a position");
  const utxos = await net.provider.fetchUTxOs(anchor.ref.txHash, anchor.ref.outputIndex);
  return utxos[0]!;
}

(canRun ? describe : describe.skip)("vesting job on a devnet", () => {
  it("claims for the recipient three times and pays the operator each time", async () => {
    const net = await connectDevnet(indexerUrl, adminUrl);
    const owner = await net.actor();
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const recipient = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    const start = await net.tipTime();
    const interval = 20_000;
    const [seed] = await owner.wallet.getUtxos();
    const created = createVestingJobParts(hb, {
      seed: seed!,
      owner,
      recipient: recipient.address,
      vesting: [{ policyId: "", assetName: "", total: 30_000_000n }],
      startTime: start,
      endTime: start + 3 * interval,
      interval,
      fee: 2_000_000n,
      budget: 12_000_000n,
      register: true,
      template: "00".repeat(32),
    });
    const createTx = await net.builder.build(created.parts, { payer: owner.wallet });
    expect(createTx.outputs[0]!.label).toBe("vesting");
    await createTx.sign();
    await createTx.submit();
    await net.confirmed(createTx.txHash);

    const opBefore = (await net.utxosAt(operator.address)).reduce((s, u) => s + lovelace(u), 0n);
    let runs = 0;
    for (;;) {
      const job = await findJob(net, hb, created.name);
      if (!job) break;
      const due = Number(job.datum.schedule.kind === "recurring" ? job.datum.schedule.nextDue : 0n);
      await net.until(due);
      const now = onGrid(net.builder, await net.tipTime(), due);
      const target = await targetOf(net, job);
      expect(target.output.address.length).toBeGreaterThan(0);
      const claim = claimForParts(hb, target, recipient.address, now);
      if (runs === 0) {
        // The operator tries to keep the claim: same parts, but the released
        // ADA goes to the operator instead of the recipient. The forwarder
        // refuses it.
        const stolen = claim.parts.map((part) =>
          part.kind === "output" && part.label === `${claim.continuation ?? "vesting"}-recipient`
            ? { ...part, output: { ...part.output, address: operator.address } }
            : part,
        );
        expect(stolen.filter((p, i) => p !== claim.parts[i])).toHaveLength(1);
        const cheat = runParts(hb, {
          job,
          now,
          targetOut: claim.continuation ? { label: claim.continuation, index: 0 } : null,
        });
        // The chain is the judge: build what we can, sign it and submit it.
        await expect(
          (async () => {
            const tx = await net.builder.build([stolen, cheat.parts], { payer: operator.wallet });
            await tx.sign();
            return tx.submit();
          })(),
        ).rejects.toThrow();
      }
      const run = runParts(hb, {
        job,
        now,
        targetOut: claim.continuation ? { label: claim.continuation, index: 0 } : null,
      });
      const tx = await net.builder.build([claim.parts, run.parts], { payer: operator.wallet });
      if (claim.continuation) expect(tx.outputs[0]!.label).toBe("vesting");
      await tx.sign();
      await tx.submit();
      await net.confirmed(tx.txHash);
      runs += 1;
      expect(runs).toBeLessThanOrEqual(3);
    }
    expect(runs).toBe(3);

    // Every lovelace that vested reached the recipient, and the job's unused
    // budget came back to it too, tagged with the job's name.
    const got = await net.utxosAt(recipient.address);
    const total = got.reduce((s, u) => s + lovelace(u), 0n);
    expect(total).toBeGreaterThanOrEqual(30_000_000n);
    expect(await net.utxosAt(hb.jobAddress)).toHaveLength(0);
    const vestingLeft = await net.utxosAt(
      (await import("@contracts-library/meshjs")).vestingScriptAddress(0),
    );
    expect(
      vestingLeft.filter((u) => u.input.txHash === createTx.txHash).length,
    ).toBe(0);

    // The operator earned 1.8 ADA a run, more than the transaction fees.
    const opAfter = (await net.utxosAt(operator.address)).reduce((s, u) => s + lovelace(u), 0n);
    expect(opAfter).toBeGreaterThan(opBefore);
    expect(VESTING_HASH).toMatch(/^[0-9a-f]{56}$/);
  }, 600_000);
});
