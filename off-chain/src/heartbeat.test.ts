import { deserializeAddress, MeshWallet, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import {
  advance,
  decodeJobDatum,
  jobDatumToData,
  jobName,
  resolveAnchor,
  type JobDatum,
} from "./data.js";
import { onGrid } from "./job.js";
import { DEFAULT_JOB_PARAMS, Heartbeat } from "./scripts.js";

const bundled = hasBundledBlueprint();

const words = MeshWallet.brew() as string[];
const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });

async function addr() {
  await wallet.init();
  return wallet.getChangeAddress();
}

describe("data encoding", () => {
  it("round trips a job datum", async () => {
    const refund = await addr();
    const d: JobDatum = {
      owner: { kind: "key", hash: deserializeAddress(refund).pubKeyHash },
      refund,
      targetScript: "22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1",
      anchor: { kind: "follow", out: 2 },
      actions: [0],
      template: "ab".repeat(32),
      schedule: { kind: "recurring", nextDue: 1_000n, interval: 120_000n },
      fee: 500_000n,
      turns: { rosterPolicy: "aa".repeat(28), rosterName: "726f73746572", grace: 30_000n },
      owed: 50_000n,
    };
    const back = decodeJobDatum(serializeData(jobDatumToData(d), "Mesh"));
    expect(back.anchor).toEqual(d.anchor);
    expect(back.schedule).toEqual(d.schedule);
    expect(back.turns).toEqual(d.turns);
    expect(back.fee).toBe(500_000n);
    expect(back.owed).toBe(50_000n);
    expect(back.refund.payment).toEqual(d.owner);
  });

  it("names a job after its seed, like the validator", () => {
    const a = jobName({ txHash: "00".repeat(32), outputIndex: 0 });
    const b = jobName({ txHash: "00".repeat(32), outputIndex: 1 });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it("resolves a follow anchor against the job's own transaction", () => {
    expect(resolveAnchor({ kind: "follow", out: 3 }, { txHash: "ab", outputIndex: 1 })).toEqual({
      kind: "ref",
      ref: { txHash: "ab", outputIndex: 3 },
    });
  });

  it("advances past every missed period, like the validator", () => {
    expect(advance(10_000n, 1_000n, 9_000n)).toBe(10_000n);
    expect(advance(10_000n, 1_000n, 10_000n)).toBe(11_000n);
    expect(advance(10_000n, 1_000n, 13_500n)).toBe(14_000n);
  });

  it("puts run times on the slot grid, never before the due time", () => {
    const clock = { slotAt: (t: number) => Math.floor(t / 1000), timeAt: (s: number) => s * 1000 };
    expect(onGrid(clock, 5_500, 3_000)).toBe(5_000);
    expect(onGrid(clock, 2_000, 3_500)).toBe(4_000);
  });
});

describe("scripts", () => {
  it.runIf(bundled)("derives the deployment's scripts", async () => {
    const hb = new Heartbeat({ treasury: await addr(), ...DEFAULT_JOB_PARAMS }, 0);
    expect(hb.jobHash).toMatch(/^[0-9a-f]{56}$/);
    expect(hb.jobAddress.startsWith("addr_test")).toBe(true);
    expect(hb.autoApplyHash).not.toBe(hb.jobHash);
    const other = new Heartbeat(
      { treasury: await addr(), ...DEFAULT_JOB_PARAMS, cutBps: 500n },
      0,
    );
    expect(other.jobHash).not.toBe(hb.jobHash);
  });
});
