// Job lifecycle on a real local devnet (Yaci DevKit): create, top up, cancel.
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is bundled.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { connectDevnet } from "./devnet.js";
import { cancelParts, createJobParts, readJob, topUpParts } from "./job.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

(canRun ? describe : describe.skip)("job lifecycle on a devnet", () => {
  it("creates a job, tops it up and cancels it", async () => {
    const net = await connectDevnet(indexerUrl, adminUrl);
    const owner = await net.actor();
    const treasury = await net.actor(10);
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    const [seed] = await owner.wallet.getUtxos();
    const { name, parts } = createJobParts(hb, {
      seed: seed!,
      budget: 10_000_000n,
      datum: {
        owner: { kind: "key", hash: owner.keyHash },
        refund: owner.address,
        targetScript: "00".repeat(28),
        anchor: { kind: "token", policy: "11".repeat(28), name: "" },
        actions: [0],
        template: "",
        schedule: { kind: "recurring", nextDue: 0n, interval: 60_000n },
        fee: 500_000n,
        turns: null,
        owed: 0n,
      },
    });
    const create = await net.builder.build(parts, { payer: owner.wallet });
    await create.sign();
    await create.submit();
    const created = await net.confirmed(create.txHash);
    const jobUtxo = created.find((u) => u.output.address === hb.jobAddress)!;
    expect(jobUtxo.output.amount.some((a) => a.unit === hb.jobHash + name)).toBe(true);

    const up = await net.builder.build(topUpParts(hb, readJob(hb, jobUtxo), 5_000_000n), {
      payer: owner.wallet,
    });
    await up.sign();
    await up.submit();
    const after = await net.confirmed(up.txHash);
    const topped = readJob(hb, after.find((u) => u.output.address === hb.jobAddress)!);
    expect(topped.lovelace).toBe(15_000_000n);

    // A stranger cannot cancel: the validator wants the owner's signature.
    const stranger = await net.actor(100);
    await expect(
      net.builder.build(cancelParts(hb, topped, stranger.keyHash), { payer: stranger.wallet }),
    ).rejects.toThrow();

    const cancel = await net.builder.build(cancelParts(hb, topped, owner.keyHash), {
      payer: owner.wallet,
    });
    await cancel.sign();
    await cancel.submit();
    await net.confirmed(cancel.txHash);
    const left = await net.utxosAt(hb.jobAddress);
    expect(left.length).toBe(0);
  }, 300_000);
});
