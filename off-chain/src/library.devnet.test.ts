// Library jobs on a real local devnet: a DAO proposal moved from Draft to
// ended, and a roster settings change applied after its delay, each step done
// by an operator who is paid by the step's job.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { registerWithdrawalScript } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { connectDevnet } from "./devnet.js";
import { expectApplied, jobNamed, setupDaoProposal, setupRosterChange, submit, total } from "./fixtures.devnet.js";
import { onGrid, runParts } from "./job.js";
import { daoStepParts, nextProposalDatum, settingsApplyStepParts, stepWindow } from "./library.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

(canRun ? describe : describe.skip)("library jobs on a devnet", () => {
  it("moves a DAO proposal from draft to ended, one paid job per step", async () => {
    const net = await connectDevnet(indexerUrl, adminUrl);
    const admin = await net.actor();
    const member = await net.actor();
    const operator = await net.actor(100);
    const treasury = await net.fresh();
    const hb = new Heartbeat({ treasury: treasury.address, ...DEFAULT_JOB_PARAMS }, 0);
    const dao = await setupDaoProposal(net, hb, admin, member);

    // An operator runs each step when it is due, and is paid by its job.
    const before = total(await net.utxosAt(operator.address));
    let datum = dao.datum;
    for (const { step, name } of dao.jobs) {
      const job = (await jobNamed(net, hb, name))!;
      expect(job).not.toBeNull();
      const window = stepWindow(step, datum);
      await net.until(window.due);
      const now = onGrid(net.builder, await net.tipTime(), window.due);
      await submit(
        net,
        [
          daoStepParts(dao.proposal, (await dao.target())!, datum, step, now),
          runParts(hb, { job, now, until: window.until, targetOut: null }).parts,
        ],
        operator,
      );
      expect(await jobNamed(net, hb, name)).toBeNull();
      const next = nextProposalDatum(step, datum);
      if (next) datum = next;
    }

    // The proposal is ended (its NFT burned), every job closed, and the
    // operator came out ahead.
    expect(await dao.target()).toBeUndefined();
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
    const fx = await setupRosterChange(net, hb, admin, operator, { scriptCbor: hb.autoApply.code });

    // An operator applies it once due.
    const running = (await jobNamed(net, hb, fx.jobName))!;
    const due = fx.proposed.nextApply!;
    await net.until(due);
    const now = onGrid(net.builder, await net.tipTime(), due);
    const before = total(await net.utxosAt(operator.address));
    await submit(
      net,
      [
        settingsApplyStepParts(fx.roster, (await fx.target())!, fx.proposed, hb.autoApply, now),
        runParts(hb, { job: running, now, targetOut: null }).parts,
      ],
      operator,
    );

    // The roster now lists both operators, nothing is pending, and the job
    // closed after paying the operator.
    expectApplied((await fx.target())!.output.plutusData!, [operator.keyHash, admin.keyHash]);
    expect(await jobNamed(net, hb, fx.jobName)).toBeNull();
    expect(total(await net.utxosAt(operator.address))).toBeGreaterThan(before);
  }, 600_000);
});
