// The Tx3 templates Heartbeat jobs name, by the blake2b-256 hash of the file
// (spec/heartbeat.md section 2: a job's `template`). `heartbeat` is
// Heartbeat's own protocol, templates/heartbeat/main.tx3, where each
// transaction is a library step and the job's paid Run together: new jobs name
// it. `vesting`, `dao` and `settings` are the contracts library's own
// templates, copied in templates/ (see the README there); a job may name one
// of them, and the bot runs it the same way. The bot refuses any other hash. A
// unit test (templates.test.ts) keeps every hash in step with its file.

export type TemplateKind = "heartbeat" | "vesting" | "dao" | "settings";

export const TEMPLATES: Record<TemplateKind, { hash: string; file: string; txs: string[] }> = {
  heartbeat: {
    hash: "2ed4aa0f2903f27ac0eb36e17e4bb79ddec71246d65c17642c6d0fa2233c880b",
    file: "heartbeat/main.tx3",
    txs: [
      "run_settings_apply",
      "run_dao_accept_draft",
      "run_dao_end_voting_stage",
      "run_dao_end_proposal",
      "run_vesting_claim",
      "run_vesting_claim_close",
      "run_vesting_claim_final",
      "publish_script",
    ],
  },
  vesting: {
    hash: "01e1ce374dfc5a461cdf3103c0ffeb871d4517094d11248d47db9c3d1e5fd7fe",
    file: "vesting.tx3",
    txs: ["claim", "claim_full"],
  },
  dao: {
    hash: "60bc92baa4037f824c99190dd2aa6fb500d19f6bc6b408aa308d86c81e6f9f8e",
    file: "dao.tx3",
    txs: ["accept_draft", "end_voting_stage", "end_proposal"],
  },
  settings: {
    hash: "d93f84c8f69ab5409b173f39d1d3fd6d4550bfc819feef7db77b0b03de16df63",
    file: "settings.tx3",
    txs: ["apply_script_authorized"],
  },
};

/** Which template a job's `template` hash names, if any. */
export function templateKind(hash: string): TemplateKind | null {
  for (const [kind, t] of Object.entries(TEMPLATES)) {
    if (t.hash === hash) return kind as TemplateKind;
  }
  return null;
}
