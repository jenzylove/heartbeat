// Jobs for the library's passive steps: the three DAO proposal stage changes
// and a settings Apply after its delay. Each is a `Once` job anchored on the
// target's NFT, so it can only be paid by spending that exact instance with
// the named action.

import { type PartEntry, type PlutusScript, resolveScriptHash, type UTxO } from "@meshsdk/core";
import {
  acceptDraftParts,
  applyParts,
  endProposalParts,
  endVotingStageParts,
  nftNameOf,
  type ProposalDatum,
  type SettingsDatum,
  SETTINGS_TOKEN_NAME,
} from "@contracts-library/meshjs";

import type { JobDatum } from "./data.js";

/** Proposal redeemer constructors (contracts_library/dao/types.ak). */
export const PROPOSAL_ACTION = { acceptDraft: 1, endVotingStage: 3, endProposal: 5 } as const;
/** Settings redeemer constructor of `Apply`. */
export const SETTINGS_APPLY = 1;

export type DaoStep = keyof typeof PROPOSAL_ACTION;
export const DAO_STEPS: DaoStep[] = ["acceptDraft", "endVotingStage", "endProposal"];

/** Drop the validity parts a library builder adds, so one window covers the
 * whole transaction. */
export function withoutValidity(parts: PartEntry[]): PartEntry[] {
  const out: PartEntry[] = [];
  const walk = (p: unknown) => {
    if (Array.isArray(p)) return p.forEach(walk);
    if (!p || typeof p !== "object") return;
    if ((p as { kind?: string }).kind === "validity") return;
    out.push(p as PartEntry);
  };
  walk(parts);
  return out;
}

export function phaseEnds(d: ProposalDatum) {
  const draftEnd = d.startTime + d.timingConfig.draftLength;
  const votingEnd = draftEnd + d.timingConfig.votingLength;
  return { draftEnd, votingEnd, tallyEnd: votingEnd + d.timingConfig.tallyLength };
}

/** When a DAO step becomes due, and the deadline it must land by, if any. */
export function stepWindow(step: DaoStep, d: ProposalDatum): { due: number; until?: number } {
  const e = phaseEnds(d);
  switch (step) {
    case "acceptDraft":
      return { due: d.startTime, until: e.draftEnd };
    case "endVotingStage":
      return { due: e.votingEnd };
    case "endProposal":
      return { due: e.tallyEnd };
  }
}

export type LibraryJob = {
  owner: JobDatum["owner"];
  refund: string;
  fee: bigint;
  template: string;
  turns?: JobDatum["turns"];
};

/** The datum of a job that runs one DAO step on one proposal. */
export function daoStepJob(
  base: LibraryJob,
  proposal: { policy: string; name: string; datum: ProposalDatum },
  step: DaoStep,
): JobDatum {
  return {
    owner: base.owner,
    refund: base.refund,
    targetScript: proposal.policy,
    anchor: { kind: "token", policy: proposal.policy, name: proposal.name },
    actions: [PROPOSAL_ACTION[step]],
    template: base.template,
    schedule: { kind: "once", due: BigInt(stepWindow(step, proposal.datum).due) },
    fee: base.fee,
    turns: base.turns ?? null,
    owed: 0n,
  };
}

/** The datum of a job that applies a settings instance's pending value. */
export function settingsApplyJob(
  base: LibraryJob,
  settings: { policy: string; datum: SettingsDatum },
): JobDatum {
  if (settings.datum.nextApply === null) throw new Error("Nothing is waiting to be applied");
  return {
    owner: base.owner,
    refund: base.refund,
    targetScript: settings.policy,
    anchor: { kind: "token", policy: settings.policy, name: SETTINGS_TOKEN_NAME },
    actions: [SETTINGS_APPLY],
    template: base.template,
    schedule: { kind: "once", due: BigInt(settings.datum.nextApply) },
    fee: base.fee,
    turns: base.turns ?? null,
    owed: 0n,
  };
}

/** The proposal's next stage, as the library validator expects it. */
export function nextProposalDatum(step: DaoStep, d: ProposalDatum): ProposalDatum | null {
  switch (step) {
    case "acceptDraft":
      return { ...d, status: { kind: "Voting" } };
    case "endVotingStage":
      return { ...d, status: { kind: "Tally", votes: d.results.map(() => 0n) } };
    case "endProposal":
      return null;
  }
}

/** Which step a proposal in this status waits for. */
export function stepFor(d: ProposalDatum): DaoStep | null {
  switch (d.status.kind) {
    case "Draft":
      return "acceptDraft";
    case "Voting":
      return "endVotingStage";
    case "Tally":
      return "endProposal";
    default:
      return null;
  }
}

/**
 * The proposal's own parts for one step, without a validity window: the
 * caller's job run sets it (`stepWindow` gives the deadline).
 */
export function daoStepParts(
  script: PlutusScript,
  proposalUtxo: UTxO,
  datum: ProposalDatum,
  step: DaoStep,
  now: number,
): PartEntry[] {
  const common = { script, proposalUtxo, datum, validFrom: now };
  const next = nextProposalDatum(step, datum);
  switch (step) {
    case "acceptDraft":
      return withoutValidity(acceptDraftParts({ ...common, continuationDatum: next! }));
    case "endVotingStage":
      return withoutValidity(endVotingStageParts({ ...common, continuationDatum: next! }));
    case "endProposal":
      // A proposal whose winner clears the execute threshold also needs its
      // effect's withdraw-0; jobs only end proposals that execute nothing.
      return withoutValidity(endProposalParts(common));
  }
}

/** The settings instance's own parts for `Apply`, authorized by `auto_apply`. */
export function settingsApplyStepParts(
  script: PlutusScript,
  settingsUtxo: UTxO,
  datum: SettingsDatum,
  autoApply: PlutusScript,
  now: number,
): PartEntry[] {
  return withoutValidity(
    applyParts({
      script,
      settingsUtxo,
      datum,
      validFrom: now,
      applyAuth: { kind: "script", hash: resolveScriptHash(autoApply.code, autoApply.version) },
      authorizer: { scriptCbor: autoApply.code },
    }),
  );
}

/** The NFT name a library target holds under `policy`. */
export function targetName(u: UTxO, policy: string): string {
  return nftNameOf(u, policy);
}
