// Job runs built from Heartbeat's Tx3 protocol (templates/heartbeat/main.tx3)
// through a TRP endpoint, as an alternative to the MeshJS builders in job.ts,
// vesting.ts and library.ts. The template does the target's step and the
// job's Run in one transaction; this layer picks the template and computes the
// values Tx3 cannot (slots, the next due time, the vesting split).
//
// The choice of template follows `runParts` in job.ts exactly, so a run built
// here and one built with MeshJS pass the same on-chain rules. Keep the two
// in step.

import { deserializeDatum, type PlutusScript, resolveScriptHash, type UTxO } from "@meshsdk/core";
import { nftNameOf, vestingScript } from "@contracts-library/meshjs";
import { CardanoSigner, Ed25519Signer, Party, type ResolvedTx } from "tx3-sdk";
import type { ClientOptions } from "tx3-sdk/trp";

import { advance, dueOf } from "./data.js";
import { decodeProposalDatum } from "./decode.js";
import { TEMPLATES } from "./templates.js";
import { type Clock, type Job, runUntil } from "./job.js";
import { type DaoStep, stepWindow } from "./library.js";
import type { Heartbeat } from "./scripts.js";
import { Client } from "./tx3/client/heartbeat/protocol.js";
import { decodeVestingDatum, remainderValue, vestingForwarder } from "./vesting.js";

/** blake2b-256 of templates/heartbeat/main.tx3: the `template` a job names to
 * be run from it. A unit test keeps it in step with the file. */
export const HEARTBEAT_TEMPLATE_HASH = TEMPLATES.heartbeat.hash;

/** Lovelace a forwarded release must carry at least; the operator tops it up. */
export const RECIPIENT_MIN_LOVELACE = 1_500_000n;

/** The transactions of the Heartbeat protocol a run can use. */
export type RunTemplate =
  | "run_settings_apply"
  | "run_settings_apply_treasury"
  | "run_dao_accept_draft"
  | "run_dao_accept_draft_treasury"
  | "run_dao_end_voting_stage"
  | "run_dao_end_voting_stage_treasury"
  | "run_dao_end_proposal"
  | "run_dao_end_proposal_treasury"
  | "run_vesting_claim"
  | "run_vesting_claim_close"
  | "run_vesting_claim_close_treasury"
  | "run_vesting_claim_final"
  | "run_vesting_claim_final_treasury";

/** What the job is run against: the target UTxO, as the MeshJS builders take it. */
export type Tx3Target =
  /** A roster settings instance whose pending value is due. */
  | { kind: "settings"; utxo: UTxO; script: PlutusScript }
  /** A DAO proposal and the step the job pays for. */
  | { kind: "dao"; step: DaoStep; utxo: UTxO; script: PlutusScript }
  /** A vesting position paying through the job's forwarder to `recipient`.
   * `forwarderRef` is a UTxO carrying the forwarder as a reference script
   * (`txHash#index`), see `scriptRefIn` and `publishScriptTx`. */
  | { kind: "vesting"; utxo: UTxO; recipient: string; forwarderRef: string };

export type Tx3Run = {
  /** A UTxO carrying auto_apply as a reference script; settings runs need it. */
  autoApplyRef?: string;
  job: Job;
  target: Tx3Target;
  /** The validity lower bound, in ms, already on the slot grid. */
  now: number;
  /** Converts times to slots (a Mesh TxBuilder is one). */
  clock: Clock;
};

export type Tx3RunPlan = {
  template: RunTemplate;
  /** Template arguments, by their names in main.tx3. */
  args: Record<string, unknown>;
  /** Address of each party the template names. */
  parties: Record<string, string>;
  /** What the operator keeps, before the transaction fee. */
  earned: bigint;
  /** Whether this run closes the job. */
  closes: boolean;
  /** Lovelace paid to the treasury (0 when the cut stays owed or is forgiven). */
  toTreasury: bigint;
};

const bytes = (hex: string) => Buffer.from(hex, "hex");
const ref = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
const lovelaceOf = (u: UTxO) =>
  BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

/** Single CBOR of a script Mesh holds double wrapped, as Tx3 witnesses take it. */
export function flatScript(s: PlutusScript): string {
  const hex = s.code;
  const tag = Number.parseInt(hex.slice(0, 2), 16);
  const header = tag === 0x58 ? 4 : tag === 0x59 ? 6 : tag === 0x5a ? 10 : 0;
  return hex.slice(header);
}

/** Reward address bytes of a script stake credential (CIP-19 header 0xf0 | network). */
export function scriptRewardBytes(hash: string, networkId: 0 | 1): string {
  return (0xf0 | networkId).toString(16) + hash;
}

/** A UtxoRef no run reads, for `auto_apply_ref` when the run is not a
 * settings apply (Tx3 wants every env value bound). */
const UNUSED_REF = `${"00".repeat(32)}#0`;

/** The protocol environment for one deployment. `autoApplyRef` is a UTxO
 * carrying the auto_apply script as a reference script; settings runs need it. */
export function tx3Env(hb: Heartbeat, autoApplyRef?: string): Record<string, unknown> {
  return {
    job_hash: hb.jobHash,
    job_script: flatScript(hb.job),
    cut_bps: Number(hb.params.cutBps),
    vesting_script: flatScript(vestingScript()),
    auto_apply_ref: autoApplyRef ?? UNUSED_REF,
    auto_apply_reward: scriptRewardBytes(hb.autoApplyHash, hb.networkId),
  };
}

/** The first UTxO in `utxos` that carries a reference script with this hash,
 * as `txHash#index`, or null. */
export function scriptRefIn(utxos: UTxO[], hash: string): string | null {
  const u = scriptRefUtxo(utxos, hash);
  return u ? ref(u) : null;
}

/** The UTxO holding a reference copy of the script `hash`, if any. */
export function scriptRefUtxo(utxos: UTxO[], hash: string): UTxO | null {
  for (const u of utxos) {
    const code = u.output.scriptRef;
    const h = u.output.scriptHash ?? (code ? refScriptHash(code) : null);
    if (h === hash) return u;
  }
  return null;
}

/** Hash of a reference script as Blockfrost style providers return it (the
 * script CBOR, possibly wrapped in the [version, bytes] script ref). */
function refScriptHash(code: string): string | null {
  for (const version of ["V3", "V2", "V1"] as const) {
    try {
      return resolveScriptHash(code, version);
    } catch {
      /* try the next */
    }
  }
  return null;
}

/** Lovelace a reference script UTxO holds: the ledger minimum for its size
 * (Conway: (160 + size) * 4310) with room to spare. */
export function referenceLovelace(script: PlutusScript): number {
  const size = flatScript(script).length / 2 + 200;
  return Math.ceil(((160 + size) * 4310) / 100_000) * 100_000;
}

/** Publish `script` as a reference script on a UTxO the operator keeps, at
 * `store`: an address of the operator's that its runs do not spend from. */
export async function publishScriptTx(
  trp: string | ClientOptions,
  hb: Heartbeat,
  operator: Party,
  store: string,
  script: PlutusScript,
  autoApplyRef?: string,
): Promise<ResolvedTx> {
  const options = typeof trp === "string" ? { endpoint: trp } : trp;
  const client = new Client(options, "local").withOperator(operator).withStore(Party.address(store));
  return client
    .publishScript({ script: bytes(flatScript(script)), lovelace: referenceLovelace(script) } as never)
    .env(tx3Env(hb, autoApplyRef))
    .resolve();
}

/** The slot whose start is `time`, or the last one before it. */
function slotAtOrBefore(clock: Clock, time: number): number {
  let slot = clock.slotAt(time);
  while (clock.timeAt(slot) > time) slot -= 1;
  return slot;
}

type J = { constructor?: number | bigint; fields?: J[]; bytes?: string; int?: number | bigint; list?: J[] };

/** The pending `next` roster of a settings UTxO, as the template takes it. */
function pendingRoster(u: UTxO) {
  if (!u.output.plutusData) throw new Error("Settings UTxO without an inline datum");
  const [, next] = deserializeDatum<J>(u.output.plutusData).fields!;
  if (Number(next!.constructor) !== 0) throw new Error("Nothing is waiting to be applied");
  const roster = next!.fields![0]!;
  if (Number(roster.constructor) !== 0 || roster.fields?.length !== 4) {
    throw new Error("The pending value is not a roster");
  }
  const [ops, turn, penalty, share] = roster.fields;
  return {
    operators: ops!.list!.map((o) => bytes(o.bytes!)),
    turn_length: Number(turn!.int),
    penalty: Number(penalty!.int),
    owner_share: Number(share!.int),
  };
}

/**
 * Which template runs this job against this target, and its arguments. Pure:
 * reads nothing from the chain. Throws when the run is not possible (not
 * due, a template mismatch) or not covered by the templates (turns mode
 * inside the grace window, a vesting position holding tokens).
 */
export function planTx3Run(hb: Heartbeat, r: Tx3Run): Tx3RunPlan {
  const { job, target, now, clock } = r;
  const d = job.datum;
  const nowBig = BigInt(now);
  const due = dueOf(d.schedule);
  if (nowBig < due) throw new Error("The job is not due yet");
  if (d.turns && nowBig < due + d.turns.grace) {
    throw new Error("Turns mode inside the grace window needs the roster: use the MeshJS builders");
  }
  if (clock.timeAt(clock.slotAt(now)) !== now) throw new Error("`now` is not on the slot grid");

  // Fee accounting, as job_rules.ak and runParts.
  const cut = hb.cut(d.fee);
  const earned = d.fee - cut;
  const owed = d.owed + cut;
  const left = job.lovelace - earned;
  const outOfBudget = left - owed < d.fee + hb.params.reserve;

  const parties: Record<string, string> = {
    job: hb.jobAddress,
    treasury: hb.params.treasury,
    refund: hb.toBech32(d.refund),
  };
  const common = {
    job_ref: ref(job.utxo),
    job_name: bytes(job.name),
    since_slot: clock.slotAt(now),
    until_slot: slotAtOrBefore(clock, runUntil(d, now, false)),
  };

  // Where the target continues: only a partial vesting claim keeps a
  // `ByRef`/`Follow` target alive; `ByToken` targets always count as continuing.
  let targetContinues: boolean;
  let base: string;
  let args: Record<string, unknown>;

  switch (target.kind) {
    case "settings": {
      if (d.anchor.kind !== "token") throw new Error("A settings job is anchored to the settings NFT");
      base = "run_settings_apply";
      targetContinues = true;
      parties.settings = target.utxo.output.address;
      args = {
        ...common,
        settings_ref: ref(target.utxo),
        settings_script: bytes(flatScript(target.script)),
        new_current: pendingRoster(target.utxo),
      };
      break;
    }
    case "dao": {
      if (d.anchor.kind !== "token") throw new Error("A DAO job is anchored to the proposal NFT");
      const policy = resolveScriptHash(target.script.code, target.script.version);
      if (!target.utxo.output.plutusData) throw new Error("Proposal UTxO without an inline datum");
      const proposal = decodeProposalDatum(target.utxo.output.plutusData);
      targetContinues = true;
      parties.proposal = target.utxo.output.address;
      const step = {
        ...common,
        proposal_ref: ref(target.utxo),
        proposal_script: bytes(flatScript(target.script)),
      };
      if (target.step === "acceptDraft") {
        base = "run_dao_accept_draft";
        const until = stepWindow("acceptDraft", proposal).until!;
        args = { ...step, until_slot: slotAtOrBefore(clock, runUntil(d, now, false, until)) };
      } else if (target.step === "endVotingStage") {
        base = "run_dao_end_voting_stage";
        args = { ...step, votes: proposal.results.map(() => 0) };
      } else {
        base = "run_dao_end_proposal";
        args = {
          ...step,
          proposal_hash: bytes(policy),
          proposal_name: bytes(nftNameOf(target.utxo, policy)),
        };
      }
      break;
    }
    case "vesting": {
      const fwd = vestingForwarder(hb, target.recipient);
      if (!target.utxo.output.plutusData) throw new Error("Vesting UTxO without an inline datum");
      const vd = decodeVestingDatum(target.utxo.output.plutusData);
      if (vd.beneficiary.kind !== "script" || vd.beneficiary.hash !== fwd.hash) {
        throw new Error("This vesting position does not pay through this job's forwarder");
      }
      if (target.utxo.output.amount.some((a) => a.unit !== "lovelace")) {
        throw new Error("The vesting template moves ada only: use the MeshJS builders");
      }
      const keep = remainderValue(vd, now);
      const required = keep ? BigInt(keep[0]!.quantity) : 0n;
      const released = lovelaceOf(target.utxo) - required;
      const toRecipient = released < RECIPIENT_MIN_LOVELACE ? RECIPIENT_MIN_LOVELACE : released;
      targetContinues = keep !== null;
      parties.vesting = target.utxo.output.address;
      parties.recipient = target.recipient;
      args = {
        ...common,
        vesting_ref: ref(target.utxo),
        to_recipient: Number(toRecipient),
        forwarder_ref: target.forwarderRef,
        forwarder_reward: bytes(scriptRewardBytes(fwd.hash, hb.networkId)),
        forwarder_hash: bytes(fwd.hash),
      };
      if (keep) args.required_ada = Number(required);
      base = keep ? "run_vesting_claim" : "run_vesting_claim_final";
      break;
    }
  }

  const closes = d.schedule.kind === "once" || !targetContinues || outOfBudget;
  const toTreasury = closes && owed >= hb.params.treasuryMin ? owed : 0n;

  let template: string;
  if (!closes) {
    // Only a vesting job keeps running with a continuing target here: a job
    // anchored by token is `Once` in every library job this protocol runs.
    if (base !== "run_vesting_claim" || d.schedule.kind !== "recurring") {
      throw new Error("A recurring job on this target has no Tx3 template: use the MeshJS builders");
    }
    template = base;
    args.next_due = Number(advance(d.schedule.nextDue, d.schedule.interval, nowBig));
    args.interval = Number(d.schedule.interval);
  } else {
    template = base === "run_vesting_claim" ? "run_vesting_claim_close" : base;
    if (toTreasury > 0n) template += "_treasury";
  }

  return { template: template as RunTemplate, args, parties, earned, closes, toTreasury };
}

/** Bind the parties of a plan, and the operator who pays and signs. */
function clientFor(trp: ClientOptions, plan: Tx3RunPlan, operator: Party): Client {
  const c = new Client(trp, "local").withOperator(operator);
  for (const [name, address] of Object.entries(plan.parties)) {
    const party = Party.address(address);
    switch (name) {
      case "job": c.withJob(party); break;
      case "treasury": c.withTreasury(party); break;
      case "refund": c.withRefund(party); break;
      case "settings": c.withSettings(party); break;
      case "proposal": c.withProposal(party); break;
      case "vesting": c.withVesting(party); break;
      case "recipient": c.withRecipient(party); break;
    }
  }
  return c;
}

/** Method names of the generated client, by template. */
const METHOD: Record<RunTemplate, keyof Client> = {
  run_settings_apply: "runSettingsApply",
  run_settings_apply_treasury: "runSettingsApplyTreasury",
  run_dao_accept_draft: "runDaoAcceptDraft",
  run_dao_accept_draft_treasury: "runDaoAcceptDraftTreasury",
  run_dao_end_voting_stage: "runDaoEndVotingStage",
  run_dao_end_voting_stage_treasury: "runDaoEndVotingStageTreasury",
  run_dao_end_proposal: "runDaoEndProposal",
  run_dao_end_proposal_treasury: "runDaoEndProposalTreasury",
  run_vesting_claim: "runVestingClaim",
  run_vesting_claim_close: "runVestingClaimClose",
  run_vesting_claim_close_treasury: "runVestingClaimCloseTreasury",
  run_vesting_claim_final: "runVestingClaimFinal",
  run_vesting_claim_final_treasury: "runVestingClaimFinalTreasury",
};

/**
 * Resolve a run through a TRP endpoint. The result is unsigned unless
 * `operator` is a signer party: then `await tx.sign()` and `.submit()`.
 * Otherwise attach the operator's witness with `tx.addWitness` first.
 */
export async function resolveTx3Run(
  trp: string | ClientOptions,
  hb: Heartbeat,
  r: Tx3Run,
  operator: Party,
): Promise<{ plan: Tx3RunPlan; tx: ResolvedTx }> {
  const plan = planTx3Run(hb, r);
  const options = typeof trp === "string" ? { endpoint: trp } : trp;
  const client = clientFor(options, plan, operator);
  // The generated parameter types name arguments in camelCase, but the
  // runtime matches the template's own (snake_case) names.
  const build = (client[METHOD[plan.template]] as (a: unknown) => ReturnType<Client["runVestingClaim"]>).bind(client);
  if (r.target.kind === "settings" && !r.autoApplyRef) {
    throw new Error("A settings run reads auto_apply from a reference input: pass autoApplyRef");
  }
  const tx = await build(plan.args).env(tx3Env(hb, r.autoApplyRef)).resolve();
  return { plan, tx };
}

/** A signing operator party from a raw 32-byte ed25519 key (hex). */
export const keyOperator = (address: string, privateKeyHex: string): Party =>
  Party.signer(Ed25519Signer.fromHex(address, privateKeyHex));

/** A signing operator party from a CIP-1852 mnemonic, as the bot's wallet. */
export async function mnemonicOperator(address: string, words: string[]): Promise<Party> {
  return Party.signer(await CardanoSigner.fromMnemonic(address, words.join(" ")));
}
