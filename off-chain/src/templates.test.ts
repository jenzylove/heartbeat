// Every template hash in TEMPLATES is the blake2b-256 of its file, and every
// transaction it lists is in the file: a job names a template by this hash,
// so an edited file must come with a new hash.

import { readFileSync } from "node:fs";

import { blake2b } from "@meshsdk/core-cst";
import { describe, expect, it } from "vitest";

import { TEMPLATES, templateKind } from "./templates.js";
import { HEARTBEAT_TEMPLATE_HASH } from "./tx3.js";

const dir = new URL("../templates/", import.meta.url);

describe("Tx3 templates", () => {
  for (const [kind, t] of Object.entries(TEMPLATES)) {
    it(`${kind}: the hash is the file's, and its transactions are in it`, () => {
      const file = readFileSync(new URL(t.file, dir));
      expect(blake2b.hash(file.toString("hex"), 32)).toBe(t.hash);
      for (const tx of t.txs) expect(file.toString()).toMatch(new RegExp(`\\btx ${tx}\\(`));
      expect(templateKind(t.hash)).toBe(kind);
    });
  }

  it("new jobs name Heartbeat's own protocol", () => {
    expect(HEARTBEAT_TEMPLATE_HASH).toBe(TEMPLATES.heartbeat.hash);
    expect(templateKind("00".repeat(32))).toBeNull();
  });
});
