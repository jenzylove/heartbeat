// Jobs as the app shows them: read from the job address, described in plain
// terms, and classified the way an operator bot classifies them
// (off-chain/src/bot.ts `classify`): due, or refused for a reason.

import { deserializeAddress, deserializeDatum, serializeAddressObj, scriptAddress as jsonScriptAddress, type UTxO } from "@meshsdk/core";
import {
  decodeProposalDatum,
  decodeRoster,
  decodeSettingsDatum,
  decodeVestingDatum,
  dueOf,
  type Heartbeat,
  type Job,
  onTurn,
  PROPOSAL_ACTION,
  readJob,
  resolveAnchor,
  SETTINGS_APPLY,
  stepFor,
  stepWindow,
  templateKind,
  VESTING_HASH,
  vestingForwarder,
} from "heartbeat-off-chain";

import type { Chain } from "./chain.js";

export type JobKind = "vesting" | "settings" | "dao-accept" | "dao-end-voting" | "dao-end" | "unknown";

export const KIND_LABEL: Record<JobKind, string> = {
  vesting: "Vesting release",
  settings: "Settings apply",
  "dao-accept": "DAO accept draft",
  "dao-end-voting": "DAO end voting",
  "dao-end": "DAO end proposal",
  unknown: "Unknown target",
};

export type Verdict =
  | { state: "due" }
  | { state: "waiting"; reason: string; until?: number }
  | { state: "refused"; reason: string };

export type JobView = {
  job: Job;
  name: string;
  kind: JobKind;
  /** Next due time, ms. */
  due: number;
  /** Ms between runs (recurring jobs). */
  interval: number | null;
  fee: bigint;
  /** Lovelace in the job, owed cut included. */
  lovelace: bigint;
  /** Budget the owner still has in it: lovelace minus the owed cut. */
  budget: bigint;
  /** Paid runs so far, read from the owed protocol cut. */
  runs: number | null;
  /** Runs the budget still pays for. */
  runsLeft: number;
  /** Where releases (vesting) or the leftover budget go. */
  refund: string;
  ownerKey: string | null;
  turns: boolean;
  /** The next run closes the job. */
  closesNext: boolean;
  verdict: Verdict;
};

/** Every job UTxO at the deployment's job address. */
export async function readJobs(chain: Chain): Promise<Job[]> {
  const hb = chain.hb;
  if (!hb) return [];
  const out: Job[] = [];
  for (const u of await chain.provider.fetchAddressUTxOs(hb.jobAddress)) {
    try {
      out.push(readJob(hb, u));
    } catch {
      // Not a job.
    }
  }
  return out;
}

export async function findJob(chain: Chain, name: string): Promise<Job | null> {
  const hb = chain.hb;
  if (!hb) return null;
  const unit = hb.jobHash + name;
  const u = (await chain.provider.fetchAddressUTxOs(hb.jobAddress)).find((x) => x.output.amount.some((a) => a.unit === unit));
  return u ? readJob(hb, u) : null;
}

/** The vesting position a vesting job follows. */
export async function vestingTarget(chain: Chain, job: Job): Promise<UTxO | null> {
  const anchor = resolveAnchor(job.datum.anchor, job.utxo.input);
  if (anchor.kind !== "ref") return null;
  const [u] = await chain.provider.fetchUTxOs(anchor.ref.txHash, anchor.ref.outputIndex).catch(() => [] as UTxO[]);
  return u ?? null;
}

const scriptAddressOf = (hash: string, networkId: 0 | 1) => serializeAddressObj(jsonScriptAddress(hash), networkId);

function scriptHashOf(address: string): string | null {
  try {
    return deserializeAddress(address).scriptHash || null;
  } catch {
    return null;
  }
}

function datumFields(u: UTxO): number {
  if (!u.output.plutusData) return 0;
  const d = deserializeDatum(u.output.plutusData) as { fields?: unknown[] };
  return d.fields?.length ?? 0;
}

function kindFromActions(job: Job): JobKind {
  const d = job.datum;
  if (d.targetScript === VESTING_HASH) return "vesting";
  if (d.actions.includes(PROPOSAL_ACTION.endVotingStage)) return "dao-end-voting";
  if (d.actions.includes(PROPOSAL_ACTION.endProposal)) return "dao-end";
  // Action 1 is both the settings Apply and the DAO accept draft: the target tells.
  return "unknown";
}

/** Runs the budget pays for: a run that leaves less than fee + reserve closes the job. */
export function runsLeftOf(hb: Heartbeat, lovelace: bigint, owed: bigint, fee: bigint): number {
  const a = lovelace - owed;
  if (fee <= 0n) return Infinity;
  if (a < fee + hb.params.reserve) return 1;
  return 1 + Number((a - fee - hb.params.reserve) / fee);
}

/**
 * Describe each job and decide, as a bot would at `now`, whether it can run.
 * `me` is an operator key: with it, another operator's turn is a refusal;
 * without it, the job just waits for the operator on turn.
 */
export async function describeJobs(chain: Chain, jobs: Job[], now: number, me?: string): Promise<JobView[]> {
  const hb = chain.hb!;
  const cache = new Map<string, Promise<UTxO[]>>();
  const at = (address: string) => {
    let p = cache.get(address);
    if (!p) {
      p = chain.provider.fetchAddressUTxOs(address).catch(() => [] as UTxO[]);
      cache.set(address, p);
    }
    return p;
  };

  const views: JobView[] = [];
  for (const job of jobs) {
    const d = job.datum;
    const due = Number(dueOf(d.schedule));
    const cut = hb.cut(d.fee);
    const runsLeft = runsLeftOf(hb, job.lovelace, d.owed, d.fee);
    const view: JobView = {
      job,
      name: job.name,
      kind: kindFromActions(job),
      due,
      interval: d.schedule.kind === "recurring" ? Number(d.schedule.interval) : null,
      fee: d.fee,
      lovelace: job.lovelace,
      budget: job.lovelace - d.owed,
      runs: cut > 0n ? Number(d.owed / cut) : null,
      runsLeft,
      refund: hb.toBech32(d.refund),
      ownerKey: d.owner.kind === "key" ? d.owner.hash : null,
      turns: d.turns !== null,
      closesNext: d.schedule.kind === "once" || runsLeft <= 1,
      verdict: { state: "due" },
    };
    views.push(view);
    view.verdict = await classifyOne(chain, job, view, now, at, me);
  }
  return views;
}

async function classifyOne(
  chain: Chain,
  job: Job,
  view: JobView,
  now: number,
  at: (address: string) => Promise<UTxO[]>,
  me?: string,
): Promise<Verdict> {
  const hb = chain.hb!;
  const d = job.datum;
  if (!templateKind(d.template)) return { state: "refused", reason: "Unknown template: no bot will run it." };

  // The target first, so the kind is known even while the job waits.
  let targetVerdict: Verdict | null = null;
  let due = view.due;
  try {
    const anchor = resolveAnchor(d.anchor, job.utxo.input);
    if (anchor.kind === "ref") {
      const target = await vestingTarget(chain, job);
      if (!target) targetVerdict = { state: "refused", reason: "Its vesting position is gone." };
      else if (scriptHashOf(target.output.address) !== VESTING_HASH || !target.output.plutusData) {
        targetVerdict = { state: "refused", reason: "Its target is not a vesting position." };
      } else {
        const vd = decodeVestingDatum(target.output.plutusData);
        const recipient = hb.toBech32(d.refund);
        const fwd = vestingForwarder(hb, recipient);
        if (vd.beneficiary.kind !== "script" || vd.beneficiary.hash !== fwd.hash) {
          targetVerdict = { state: "refused", reason: "Its vesting position does not pay through the job's forwarder." };
        }
        // The claim at the due time takes everything left: the run closes the job.
        if (vd.endTime <= view.due) view.closesNext = true;
      }
    } else if (anchor.kind === "token") {
      const unit = anchor.policy + anchor.name;
      const target = (await at(scriptAddressOf(d.targetScript, hb.networkId))).find((u) =>
        u.output.amount.some((a) => a.unit === unit),
      );
      if (!target) targetVerdict = { state: "refused", reason: "Its target is gone." };
      else if (datumFields(target) === 3) {
        view.kind = "settings";
        const sd = decodeSettingsDatum(target.output.plutusData!);
        if (!d.actions.includes(SETTINGS_APPLY) || sd.next === null || sd.nextApply === null) {
          targetVerdict = { state: "refused", reason: "Nothing is waiting to be applied." };
        } else due = Math.max(due, sd.nextApply);
      } else {
        const pd = decodeProposalDatum(target.output.plutusData!);
        if (view.kind === "unknown") view.kind = "dao-accept";
        const step = stepFor(pd);
        if (!step || !d.actions.includes(PROPOSAL_ACTION[step])) {
          targetVerdict = { state: "refused", reason: "The proposal is not at this job's step." };
        } else {
          const w = stepWindow(step, pd);
          due = Math.max(due, w.due);
          if (w.until !== undefined && now >= w.until) {
            targetVerdict = { state: "refused", reason: "The step's deadline has passed." };
          }
        }
      }
    } else {
      targetVerdict = { state: "refused", reason: "Its target can not be found." };
    }
  } catch {
    targetVerdict = { state: "refused", reason: "Its target can not be read." };
  }

  if (now < due) return { state: "waiting", reason: `Not due until ${new Date(due).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`, until: due };

  if (d.turns) {
    const unit = d.turns.rosterPolicy + d.turns.rosterName;
    const holder = (await at(scriptAddressOf(d.turns.rosterPolicy, hb.networkId))).find((u) =>
      u.output.amount.some((a) => a.unit === unit),
    );
    if (!holder?.output.plutusData) return { state: "refused", reason: "Its roster is gone." };
    const roster = decodeRoster(holder.output.plutusData);
    const onTurnKey = onTurn(roster, BigInt(due));
    const graceEnd = due + Number(d.turns.grace);
    if (now < graceEnd) {
      if (me && onTurnKey !== me) return { state: "refused", reason: "Another operator's turn." };
      if (!me) {
        return {
          state: "waiting",
          reason: `Turn of operator ${onTurnKey.slice(0, 8)}. Others refuse it until ${new Date(graceEnd).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}.`,
          until: graceEnd,
        };
      }
    }
  }
  return targetVerdict ?? { state: "due" };
}

/** Jobs this key owns. */
export const ownedBy = (views: JobView[], keyHash: string) => views.filter((v) => v.ownerKey === keyHash);
