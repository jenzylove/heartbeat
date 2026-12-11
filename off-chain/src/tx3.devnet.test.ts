// Job runs built from the Tx3 templates (templates/heartbeat/main.tx3),
// resolved through TRP and judged by a local Dolos devnet: three vesting
// claims forwarded to the recipient, a roster change applied after its delay,
// and a DAO proposal taken from Draft to ended. The jobs and targets are the
// same as in the MeshJS tests; only the way the run is built differs.
//
// Skips when dolos is not installed (it ships with the Tx3 toolchain, see
// templates/README.md) or when the blueprint has not been built.

import { describe, expect, it, beforeAll, afterAll } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { resolveAnchor } from "./data.js";
import { connectDolos, dolosBinary, type DolosNet, startDolos, TRP_URL } from "./dolos.js";
import { expectApplied, jobNamed, setupDaoProposal, setupRosterChange, total } from "./fixtures.devnet.js";
import { onGrid } from "./job.js";
import { nextProposalDatum, stepWindow } from "./library.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";
import { publishScriptTx, resolveTx3Run, scriptRefIn } from "./tx3.js";
import { createVestingJobParts, vestingForwarder } from "./vesting.js";

const canRun = dolosBinary() !== null && hasBundledBlueprint();

(canRun ? describe : describe.skip)("Tx3 job runs on a Dolos devnet", () => {
  let stop = () => {};
  let net: DolosNet;
  beforeAll(async () => {
    stop = await startDolos();
    net = connectDolos();
  }, 60_000);
  afterAll(() => stop());

  /** The operator publishes `script` as its own reference script; its ref. */
  async function referenceCopy(hb: Heartbeat, operator: Awaited<ReturnType<DolosNet["actor"]>>, script: Parameters<typeof publishScriptTx>[4], hash: string) {
    const store = await operator.wallet.getChangeAddress("enterprise");
    await net.submitTx3(await publishScriptTx(TRP_URL, hb, operator.party, store, script));
    const ref = scriptRefIn(await net.utxosAt(store), hash);
    expect(ref).not.toBeNull();
    return ref!;
  }

  it("claims a vesting position three times for the recipient", async () => {
    const owner = await net.actor(300);
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const recipient = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    const start = await net.tipTime();
    const interval = 20_000;
    const [seed] = (await owner.wallet.getUtxos()).filter((u) => u.output.amount.length === 1 && BigInt(u.output.amount[0]!.quantity) > 100_000_000n);
    const created = createVestingJobParts(hb, {
      seed: seed!,
      owner: { keyHash: owner.keyHash, address: owner.address },
      recipient: recipient.address,
      vesting: [{ policyId: "", assetName: "", total: 30_000_000n }],
      startTime: start,
      endTime: start + 3 * interval,
      interval,
      fee: 2_000_000n,
      budget: 12_000_000n,
      register: false,
      template: "00".repeat(32),
    });
    const tx = await net.builder.build(created.parts, { payer: owner.wallet });
    await tx.sign();
    await tx.submit();
    await net.confirmed(tx.txHash);
    const fwd = vestingForwarder(hb, recipient.address);
    expect(fwd.hash).toBe(created.forwarder.hash);
    await net.registerScript(owner, fwd.hash);
    const forwarderRef = await referenceCopy(hb, operator, fwd.script, fwd.hash);

    const before = total(await net.utxosAt(operator.address));
    const templates: string[] = [];
    for (;;) {
      const job = await jobNamed(net, hb, created.name);
      if (!job) break;
      const due = Number(job.datum.schedule.kind === "recurring" ? job.datum.schedule.nextDue : 0n);
      await net.until(due);
      const now = onGrid(net.builder, await net.tipTime(), due);
      const anchor = resolveAnchor(job.datum.anchor, job.utxo.input);
      if (anchor.kind !== "ref") throw new Error("a vesting job follows its position");
      const [target] = await net.provider.fetchUTxOs(anchor.ref.txHash, anchor.ref.outputIndex);
      const { plan, tx: run } = await resolveTx3Run(
        TRP_URL,
        hb,
        { job, target: { kind: "vesting", utxo: target!, recipient: recipient.address, forwarderRef }, now, clock: net.builder },
        operator.party,
      );
      templates.push(plan.template);
      await net.submitTx3(run);
      expect(templates.length).toBeLessThanOrEqual(3);
    }
    expect(templates).toEqual(["run_vesting_claim", "run_vesting_claim", "run_vesting_claim_final"]);
    expect(total(await net.utxosAt(recipient.address))).toBeGreaterThanOrEqual(30_000_000n);
    expect(await net.utxosAt(hb.jobAddress)).toHaveLength(0);
    expect(total(await net.utxosAt(operator.address))).toBeGreaterThan(before);
  }, 600_000);

  it("applies a roster change once its delay has passed", async () => {
    const admin = await net.actor();
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);

    const autoApplyRef = await referenceCopy(hb, operator, hb.autoApply, hb.autoApplyHash);
    await net.registerScript(admin, hb.autoApplyHash);
    const [txHash, index] = autoApplyRef.split("#");
    const [reference] = await net.provider.fetchUTxOs(txHash!, Number(index));
    const fx = await setupRosterChange(net, hb, admin, operator, { reference: reference!, scriptHash: hb.autoApplyHash });

    const job = (await jobNamed(net, hb, fx.jobName))!;
    const due = fx.proposed.nextApply!;
    await net.until(due);
    const now = onGrid(net.builder, await net.tipTime(), due);
    const before = total(await net.utxosAt(operator.address));
    const { plan, tx } = await resolveTx3Run(
      TRP_URL,
      hb,
      { job, target: { kind: "settings", utxo: (await fx.target())!, script: fx.roster }, now, clock: net.builder, autoApplyRef },
      operator.party,
    );
    expect(plan.template).toBe("run_settings_apply");
    await net.submitTx3(tx);

    expectApplied((await fx.target())!.output.plutusData!, [operator.keyHash, admin.keyHash]);
    expect(await jobNamed(net, hb, fx.jobName)).toBeNull();
    expect(total(await net.utxosAt(operator.address))).toBeGreaterThan(before);
  }, 600_000);

  it("moves a DAO proposal from draft to ended, one paid job per step", async () => {
    const admin = await net.actor();
    const member = await net.actor();
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);
    const dao = await setupDaoProposal(net, hb, admin, member);

    const before = total(await net.utxosAt(operator.address));
    let datum = dao.datum;
    for (const { step, name } of dao.jobs) {
      const job = (await jobNamed(net, hb, name))!;
      const window = stepWindow(step, datum);
      await net.until(window.due);
      const now = onGrid(net.builder, await net.tipTime(), window.due);
      const { tx } = await resolveTx3Run(
        TRP_URL,
        hb,
        { job, target: { kind: "dao", step, utxo: (await dao.target())!, script: dao.proposal }, now, clock: net.builder },
        operator.party,
      );
      await net.submitTx3(tx);
      expect(await jobNamed(net, hb, name)).toBeNull();
      const next = nextProposalDatum(step, datum);
      if (next) datum = next;
    }
    expect(await dao.target()).toBeUndefined();
    expect(total(await net.utxosAt(operator.address))).toBeGreaterThan(before);
  }, 900_000);
});

