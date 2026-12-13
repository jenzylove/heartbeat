// The operator bot: finds the jobs that are due, runs each one's library step
// with the job's paid Run in the same transaction, and submits it.
//
// One tick:
//   1. read every job UTxO at the job address;
//   2. skip a job whose template it does not know, that is not due, whose
//      target is gone or not at the job's step, or (in turns mode, inside the
//      grace window) that is another operator's turn;
//   3. run due vesting jobs together, up to `maxGroup` per transaction, with
//      one validity window, one burn for the jobs that close and one forwarder
//      withdrawal per recipient; if a group fails, run its jobs one by one;
//   4. run DAO and settings jobs one per transaction.
//
// With a TRP endpoint (`tx3`), a run of one job is built from the Tx3
// protocol (templates/heartbeat/main.tx3, see tx3.ts). Groups, and turns-mode
// runs inside the grace window, are built with MeshJS: Tx3 has no loops and
// the templates do not carry the roster. Both paths follow the same on-chain
// rules.

import { readFileSync } from "node:fs";

import {
  applyCborEncoding,
  type BuiltTx,
  deserializeDatum,
  mint,
  type PartEntry,
  type Payer,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  scriptAddress as jsonScriptAddress,
  type TxBuilder,
  type UTxO,
  guard,
  mConStr0,
  output,
  pubKeyAddress,
  validity,
  withdrawal,
} from "@meshsdk/core";
import { blake2b } from "@meshsdk/core-cst";
import { vestingScriptAddress } from "@contracts-library/meshjs";
import type { Party } from "tx3-sdk";

import { type BondConfig, bondAddress, readBonds, slashParts } from "./bond.js";
import { burnRedeemer, dueOf, resolveAnchor, type Roster } from "./data.js";
import { decodeProposalDatum, decodeRoster, decodeSettingsDatum, onTurn } from "./decode.js";
import { type Job, onGrid, readJob, runParts, runUntil } from "./job.js";
import {
  type DaoStep,
  daoStepParts,
  PROPOSAL_ACTION,
  SETTINGS_APPLY,
  settingsApplyStepParts,
  stepFor,
  stepWindow,
} from "./library.js";
import type { Heartbeat } from "./scripts.js";
import { type TemplateKind, templateKind, TEMPLATES } from "./templates.js";
import { publishScriptTx, referenceLovelace, resolveTx3Run, scriptRefUtxo, type Tx3Target } from "./tx3.js";
import { claimForParts, decodeVestingDatum, vestingForwarder } from "./vesting.js";

/** What the bot reads the chain through (a Mesh Blockfrost style provider). */
export type BotProvider = {
  get(path: string): Promise<any>;
  fetchAddressUTxOs(address: string): Promise<UTxO[]>;
  fetchUTxOs(txHash: string, index?: number): Promise<UTxO[]>;
};

export type BotConfig = {
  hb: Heartbeat;
  provider: BotProvider;
  /** Builds MeshJS runs and converts times to slots. */
  builder: TxBuilder;
  /** The operator: pays the network fee, keeps the job fee, signs in turns mode. */
  operator: { wallet: Payer; address: string; keyHash: string };
  /** Chain time in ms (the tip's slot time). */
  chainTime(): Promise<number>;
  /** Where the operator keeps reference copies of the scripts it runs: an
   * address of its own that its coin selection never spends, such as its
   * key's enterprise address. With it, runs read scripts from there instead
   * of carrying them, which keeps grouped runs under the size limit. Tx3 runs
   * need it. */
  store?: string;
  /** Build single runs from Tx3 through this TRP endpoint. */
  tx3?: {
    trp: string;
    /** The operator as a Tx3 signer party. */
    party: Party;
  };
  /** Most vesting runs in one transaction. */
  maxGroup?: number;
  /** Bond parameters of the rosters this bot serves: with them, a late run
   * of a job in turns mode slashes the bond of the operator who missed it. */
  bonds?: { exitDelay: bigint; bondMin: bigint };
  log?: (line: string) => void;
};

export type Skip = { job: string; reason: string };

export type Run = {
  /** Names of the jobs the transaction ran. */
  jobs: string[];
  kind: "vesting" | "settings" | "dao";
  txHash: string;
  /** Network fee, in lovelace. */
  fee: bigint;
  /** Transaction size, in bytes. */
  size: number;
  /** "meshjs" or "tx3". */
  via: "meshjs" | "tx3";
  /** The bond slashed in this run, if any (`txHash#index`). */
  slashed?: string;
};

export type Failure = { jobs: string[]; error: string };

export type TickReport = { ran: Run[]; skipped: Skip[]; failed: Failure[] };

/** A job the bot can run now, with its target resolved. */
type Ready =
  | { kind: "vesting"; job: Job; target: UTxO; recipient: string; due: number; roster: RosterRef | null }
  | { kind: "settings"; job: Job; target: UTxO; script: PlutusScript; due: number; roster: RosterRef | null }
  | { kind: "dao"; job: Job; target: UTxO; script: PlutusScript; step: DaoStep; due: number; until?: number; roster: RosterRef | null };

/** The roster of a job in turns mode: shown as a reference input, signed for
 * inside the grace window, and the bond to slash after it, if any. */
type RosterRef = { utxo: UTxO; sign: boolean; slash: { bond: UTxO; config: BondConfig; roster: Roster } | null };

export const DEFAULT_MAX_GROUP = 5;

/** Check every template file against its hash; throws on a mismatch. */
export function verifyTemplates(dir = new URL("../templates/", import.meta.url)): void {
  for (const [kind, t] of Object.entries(TEMPLATES)) {
    const hash = blake2b.hash(readFileSync(new URL(t.file, dir)).toString("hex"), 32);
    if (hash !== t.hash) throw new Error(`The ${kind} template ${t.file} does not match its hash`);
  }
}

/** The operator's store: its key's enterprise address, which its wallet's
 * coin selection (from its base address) never spends. */
export function storeAddress(keyHash: string, networkId: 0 | 1): string {
  return serializeAddressObj(pubKeyAddress(keyHash), networkId);
}

/** The enterprise address of a script hash: where library instances live. */
function scriptAddressOf(hash: string, networkId: 0 | 1): string {
  return serializeAddressObj(jsonScriptAddress(hash), networkId);
}

/** A script by its hash, from the provider (`scripts/{hash}/cbor`). */
export async function fetchScript(provider: BotProvider, hash: string): Promise<PlutusScript> {
  const { cbor } = (await provider.get(`scripts/${hash}/cbor`)) as { cbor: string };
  for (const code of [applyCborEncoding(cbor), cbor]) {
    try {
      if (resolveScriptHash(code, "V3") === hash) return { code, version: "V3" };
    } catch {
      /* try the other form */
    }
  }
  throw new Error(`The script ${hash} the provider returned does not hash to it`);
}

/** Fields in the inline datum of a UTxO (0 when it has none). */
function datumFields(u: UTxO): number {
  if (!u.output.plutusData) return 0;
  const d = deserializeDatum(u.output.plutusData) as { fields?: unknown[] };
  return d.fields?.length ?? 0;
}

export class Bot {
  private readonly scripts = new Map<string, PlutusScript>();
  private readonly refs = new Map<string, UTxO>();
  readonly maxGroup: number;

  constructor(readonly cfg: BotConfig) {
    this.maxGroup = cfg.maxGroup ?? DEFAULT_MAX_GROUP;
  }

  private log(line: string) {
    this.cfg.log?.(line);
  }

  private async script(hash: string): Promise<PlutusScript> {
    let s = this.scripts.get(hash);
    if (!s) {
      s = await fetchScript(this.cfg.provider, hash);
      this.scripts.set(hash, s);
    }
    return s;
  }

  /** Every job at the job address. */
  async jobs(): Promise<Job[]> {
    const { hb, provider } = this.cfg;
    const out: Job[] = [];
    for (const u of await provider.fetchAddressUTxOs(hb.jobAddress)) {
      try {
        out.push(readJob(hb, u));
      } catch {
        // Not a job (no job NFT, or a datum the job validator would refuse).
      }
    }
    return out;
  }

  /** Decide, for each job, whether it can run at `now` and against what. */
  async classify(jobs: Job[], now: number): Promise<{ ready: Ready[]; skipped: Skip[] }> {
    const { hb, provider } = this.cfg;
    const ready: Ready[] = [];
    const skipped: Skip[] = [];
    const skip = (job: Job, reason: string) => skipped.push({ job: job.name, reason });

    for (const job of jobs) {
      const d = job.datum;
      const kind: TemplateKind | null = templateKind(d.template);
      if (!kind) {
        skip(job, "unknown template");
        continue;
      }
      const due = Number(dueOf(d.schedule));
      if (now < due) {
        skip(job, "not due");
        continue;
      }

      // Turns: inside the grace window only the operator on turn may run;
      // after it anyone may, and the bond of the one who missed it is slashed.
      let roster: RosterRef | null = null;
      if (d.turns) {
        const unit = d.turns.rosterPolicy + d.turns.rosterName;
        const holder = (await provider.fetchAddressUTxOs(scriptAddressOf(d.turns.rosterPolicy, hb.networkId))).find(
          (u) => u.output.amount.some((a) => a.unit === unit),
        );
        if (!holder?.output.plutusData) {
          skip(job, "roster not found");
          continue;
        }
        const r = decodeRoster(holder.output.plutusData);
        const onTurnKey = onTurn(r, BigInt(due));
        const me = this.cfg.operator.keyHash;
        if (BigInt(now) < BigInt(due) + d.turns.grace) {
          if (onTurnKey !== me) {
            skip(job, "another operator's turn");
            continue;
          }
          roster = { utxo: holder, sign: true, slash: null };
        } else {
          let slash: RosterRef["slash"] = null;
          if (this.cfg.bonds && onTurnKey !== me) {
            const config: BondConfig = { rosterPolicy: d.turns.rosterPolicy, rosterName: d.turns.rosterName, ...this.cfg.bonds };
            const bonds = readBonds(hb, config, await provider.fetchAddressUTxOs(bondAddress(hb, config)));
            // Only a bond whose operator accepted this job can be slashed for it.
            const bond = bonds.find((b) => b.datum.operator === onTurnKey && b.datum.accepted.includes(job.name));
            if (bond) slash = { bond: bond.utxo, config, roster: r };
          }
          roster = { utxo: holder, sign: false, slash };
        }
      }

      try {
        const anchor = resolveAnchor(d.anchor, job.utxo.input);
        if (anchor.kind === "ref") {
          const [target] = await provider.fetchUTxOs(anchor.ref.txHash, anchor.ref.outputIndex).catch(() => []);
          if (!target) {
            skip(job, "target spent");
            continue;
          }
          if (target.output.address !== vestingScriptAddress(hb.networkId)) {
            skip(job, "target is not a vesting position");
            continue;
          }
          const recipient = hb.toBech32(d.refund);
          // claimForParts checks the position pays through this recipient's
          // forwarder; check it here so a mismatch is a skip, not a failure.
          const fwd = vestingForwarder(hb, recipient);
          const vd = decodeVestingDatum(target.output.plutusData!);
          if (vd.beneficiary.kind !== "script" || vd.beneficiary.hash !== fwd.hash) {
            skip(job, "vesting position does not pay through the job's forwarder");
            continue;
          }
          ready.push({ kind: "vesting", job, target, recipient, due, roster });
          continue;
        }
        if (anchor.kind !== "token") {
          skip(job, "unsupported anchor");
          continue;
        }
        const unit = anchor.policy + anchor.name;
        const target = (await provider.fetchAddressUTxOs(scriptAddressOf(d.targetScript, hb.networkId))).find((u) =>
          u.output.amount.some((a) => a.unit === unit),
        );
        if (!target) {
          skip(job, "target gone");
          continue;
        }
        const script = await this.script(d.targetScript);
        if (datumFields(target) === 3) {
          // A settings instance: Apply, once its pending value's time comes.
          const sd = decodeSettingsDatum(target.output.plutusData!);
          if (!d.actions.includes(SETTINGS_APPLY) || sd.next === null || sd.nextApply === null) {
            skip(job, "nothing to apply");
            continue;
          }
          if (now < sd.nextApply) {
            skip(job, "not due");
            continue;
          }
          ready.push({ kind: "settings", job, target, script, due: Math.max(due, sd.nextApply), roster });
          continue;
        }
        const pd = decodeProposalDatum(target.output.plutusData!);
        const step = stepFor(pd);
        if (!step || !d.actions.includes(PROPOSAL_ACTION[step])) {
          skip(job, "proposal is not at the job's step");
          continue;
        }
        const window = stepWindow(step, pd);
        if (now < window.due) {
          skip(job, "not due");
          continue;
        }
        if (window.until !== undefined && now >= window.until) {
          skip(job, "the step's deadline has passed");
          continue;
        }
        ready.push({ kind: "dao", job, target, script, step, due: Math.max(due, window.due), until: window.until, roster });
      } catch (err) {
        skip(job, `unreadable target: ${(err as Error).message}`);
      }
    }
    return { ready, skipped };
  }

  /** One pass: run everything that is due. */
  async tick(): Promise<TickReport> {
    const now = await this.cfg.chainTime();
    const { ready, skipped } = await this.classify(await this.jobs(), now);
    const report: TickReport = { ran: [], skipped, failed: [] };

    // Turns-mode runs (a signature, a roster, maybe a slash) go one by one.
    const vesting = ready.filter((r) => r.kind === "vesting" && !r.roster);
    for (const r of ready.filter((r) => r.kind === "vesting" && r.roster)) {
      await this.attempt(report, [r], () => this.runOne(r));
    }
    for (let i = 0; i < vesting.length; i += this.maxGroup) {
      const group = vesting.slice(i, i + this.maxGroup);
      if (group.length === 1) {
        await this.attempt(report, group, () => this.runOne(group[0]!));
        continue;
      }
      const grouped = await this.attempt(report, group, () => this.runVestingGroup(group), false);
      if (!grouped) {
        this.log(`group of ${group.length} failed, running them one by one`);
        for (const r of group) await this.attempt(report, [r], () => this.runOne(r));
      }
    }
    for (const r of ready.filter((r) => r.kind !== "vesting")) {
      await this.attempt(report, [r], () => this.runOne(r));
    }
    return report;
  }

  private async attempt(report: TickReport, rs: Ready[], run: () => Promise<Run>, record = true): Promise<boolean> {
    try {
      const done = await run();
      report.ran.push(done);
      this.log(`ran ${done.kind} ${done.jobs.map((j) => j.slice(0, 8)).join(",")} via ${done.via} in ${done.txHash}`);
      return true;
    } catch (err) {
      const error = (err as Error).message ?? String(err);
      if (record) report.failed.push({ jobs: rs.map((r) => r.job.name), error });
      this.log(`failed ${rs.map((r) => r.job.name.slice(0, 8)).join(",")}: ${error.slice(0, 300)}`);
      return false;
    }
  }

  /** The validity lower bound for runs due at `due`: now, on the slot grid. */
  private async nowFor(due: number): Promise<number> {
    return onGrid(this.cfg.builder, await this.cfg.chainTime(), due);
  }

  private async submit(parts: PartEntry[] | PartEntry[][], jobs: Ready[], kind: Run["kind"]): Promise<Run> {
    const ready = this.cfg.store ? await this.withReferences(parts) : parts;
    const tx: BuiltTx = await this.cfg.builder.build(ready, { payer: this.cfg.operator.wallet });
    await tx.sign();
    await tx.submit();
    await this.confirmed(tx.txHash);
    const bond = jobs.length === 1 ? jobs[0]!.roster?.slash?.bond.input : undefined;
    return {
      jobs: jobs.map((r) => r.job.name),
      kind,
      txHash: tx.txHash,
      fee: tx.fee,
      size: tx.tx.length / 2,
      via: "meshjs",
      ...(bond ? { slashed: `${bond.txHash}#${bond.outputIndex}` } : {}),
    };
  }

  private async confirmed(txHash: string) {
    for (let i = 0; i < 120; i++) {
      const u = await this.cfg.provider.fetchUTxOs(txHash).catch(() => [] as UTxO[]);
      if (u.length > 0) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`${txHash} was not seen on chain`);
  }

  /** Run one job, through Tx3 when configured and possible. */
  async runOne(r: Ready): Promise<Run> {
    const now = await this.nowFor(r.due);
    if (this.cfg.tx3 && !r.roster) return this.runTx3(r, now);
    const { hb } = this.cfg;
    const turns = r.roster
      ? { roster: r.roster.utxo, operatorKey: r.roster.sign ? this.cfg.operator.keyHash : undefined }
      : {};
    const slash = r.roster?.slash
      ? slashParts(hb, r.roster.slash.config, {
          bond: r.roster.slash.bond,
          job: r.job,
          roster: r.roster.slash.roster,
          refund: hb.toBech32(r.job.datum.refund),
        })
      : [];
    switch (r.kind) {
      case "vesting": {
        const claim = claimForParts(hb, r.target, r.recipient, now);
        const run = runParts(hb, {
          job: r.job,
          now,
          targetOut: claim.continuation ? { label: claim.continuation, index: 0 } : null,
          ...turns,
        });
        return this.submit([claim.parts, run.parts, slash], [r], "vesting");
      }
      case "settings": {
        const sd = decodeSettingsDatum(r.target.output.plutusData!);
        const step = settingsApplyStepParts(r.script, r.target, sd, hb.autoApply, now);
        const run = runParts(hb, { job: r.job, now, targetOut: null, ...turns });
        return this.submit([step, run.parts, slash], [r], "settings");
      }
      case "dao": {
        const pd = decodeProposalDatum(r.target.output.plutusData!);
        const step = daoStepParts(r.script, r.target, pd, r.step, now);
        const run = runParts(hb, { job: r.job, now, until: r.until, targetOut: null, ...turns });
        return this.submit([step, run.parts, slash], [r], "dao");
      }
    }
  }

  /** Several vesting runs in one transaction. Outputs keep part order, so
   * each continuation's index is counted as the parts are laid out. */
  async runVestingGroup(group: Ready[]): Promise<Run> {
    const { hb } = this.cfg;
    const due = Math.max(...group.map((r) => r.due));
    const now = await this.nowFor(due);
    // One window for the group: the tightest bound any of its runs needs.
    const until = Math.min(...group.map((r) => runUntil(r.job.datum, now, !!r.roster?.sign)));
    const parts: PartEntry[] = [validity({ from: now, until })];
    const burns: Record<string, bigint> = {};
    const withdrawn = new Set<string>();
    let outputs = 0;
    const rosters = new Map<string, UTxO>();

    group.forEach((r, i) => {
      if (r.kind !== "vesting") throw new Error("only vesting runs are grouped");
      if (r.roster) rosters.set(`${r.roster.utxo.input.txHash}#${r.roster.utxo.input.outputIndex}`, r.roster.utxo);
      const label = `v${i}`;
      const claim = claimForParts(hb, r.target, r.recipient, now, label);
      let continuation: { label: string; index: number } | null = null;
      for (const p of flat(claim.parts)) {
        if (p.kind === "withdrawal") {
          // One withdraw-0 per forwarder runs it for every claim it covers.
          if (withdrawn.has(r.recipient)) continue;
          withdrawn.add(r.recipient);
        }
        if (p.kind === "output") {
          if (claim.continuation && (p as { label?: string }).label === claim.continuation) {
            continuation = { label, index: outputs };
          }
          outputs += 1;
        }
        parts.push(p);
      }
      const run = runParts(hb, { job: r.job, now, noValidity: true, targetOut: continuation, label: `j${i}` });
      for (const p of flat(run.parts)) {
        if (p.kind === "mint") {
          for (const [name, q] of Object.entries((p as unknown as { assets: Record<string, string> }).assets)) {
            burns[name] = (burns[name] ?? 0n) + BigInt(q);
          }
          continue;
        }
        if (p.kind === "output") outputs += 1;
        parts.push(p);
      }
    });
    if (Object.keys(burns).length > 0) {
      parts.push(mint.plutus({ script: hb.job, redeemer: { data: burnRedeemer() }, assets: burns }));
    }
    for (const u of rosters.values()) parts.push(referenceInput({ utxo: u }));
    if (rosters.size > 0) parts.push(guard.pubKey({ keyHash: this.cfg.operator.keyHash }));
    return this.submit(parts, group, "vesting");
  }

  /** A reference copy of `script` at the operator's store, published if missing. */
  private async referenceCopy(script: PlutusScript): Promise<string> {
    const u = await this.referenceUtxo(script);
    return `${u.input.txHash}#${u.input.outputIndex}`;
  }

  private async referenceUtxo(script: PlutusScript, scriptHash?: string): Promise<UTxO> {
    const store = this.cfg.store;
    if (!store) throw new Error("The bot needs a store address for reference scripts");
    const hash = scriptHash ?? resolveScriptHash(script.code, script.version);
    const known = this.refs.get(hash);
    if (known) return known;
    let u = scriptRefUtxo(await this.cfg.provider.fetchAddressUTxOs(store), hash);
    if (!u) {
      this.log(`publishing a reference copy of ${hash.slice(0, 8)} to the store`);
      if (this.cfg.tx3) {
        const tx = await publishScriptTx(this.cfg.tx3.trp, this.cfg.hb, this.cfg.tx3.party, store, script);
        await (await tx.sign()).submit();
        await this.confirmed(tx.hash);
      } else {
        const tx = await this.cfg.builder.build(
          [output({ address: store, value: [{ unit: "lovelace", quantity: referenceLovelace(script).toString() }], scriptRef: script })],
          { payer: this.cfg.operator.wallet },
        );
        await tx.sign();
        await tx.submit();
        await this.confirmed(tx.txHash);
      }
      u = scriptRefUtxo(await this.cfg.provider.fetchAddressUTxOs(store), hash);
      if (!u) throw new Error("The reference copy did not appear at the store");
    }
    this.refs.set(hash, u);
    return u;
  }

  /** The parts with every attached Plutus script swapped for its reference
   * copy at the store (published first when missing). */
  private async withReferences(parts: unknown): Promise<PartEntry[]> {
    const out: PartEntry[] = [];
    for (const p of flat(parts)) {
      const w = (p as { witness?: { type?: string; script?: { type?: string; cbor?: string; version?: string; scriptHash?: string } } })
        .witness;
      if (w?.type !== "plutus" || w.script?.type !== "attached") {
        out.push(p);
        continue;
      }
      const u = await this.referenceUtxo(
        { code: w.script.cbor!, version: w.script.version as PlutusScript["version"] },
        w.script.scriptHash,
      );
      const source = (
        withdrawal.plutus({ script: { reference: u }, redeemer: { data: mConStr0([]) }, amount: 0n }) as unknown as {
          witness: { script: unknown };
        }
      ).witness.script;
      out.push({ ...p, witness: { ...w, script: source } } as unknown as PartEntry);
    }
    return out;
  }

  /** One run built from the Tx3 protocol and submitted through TRP. */
  private async runTx3(r: Ready, now: number): Promise<Run> {
    const { hb } = this.cfg;
    const tx3 = this.cfg.tx3!;
    let target: Tx3Target;
    let autoApplyRef: string | undefined;
    switch (r.kind) {
      case "vesting": {
        const fwd = vestingForwarder(hb, r.recipient);
        target = { kind: "vesting", utxo: r.target, recipient: r.recipient, forwarderRef: await this.referenceCopy(fwd.script) };
        break;
      }
      case "settings":
        autoApplyRef = await this.referenceCopy(hb.autoApply);
        target = { kind: "settings", utxo: r.target, script: r.script };
        break;
      case "dao":
        target = { kind: "dao", step: r.step, utxo: r.target, script: r.script };
        break;
    }
    const { tx } = await resolveTx3Run(tx3.trp, hb, { job: r.job, target, now, clock: this.cfg.builder, autoApplyRef }, tx3.party);
    const signed = await tx.sign();
    await signed.submit();
    await this.confirmed(tx.hash);
    const bytes = (tx as unknown as { txHex?: string }).txHex;
    return {
      jobs: [r.job.name],
      kind: r.kind,
      txHash: tx.hash,
      fee: BigInt((tx as unknown as { fee?: number | bigint }).fee ?? 0),
      size: bytes ? bytes.length / 2 : 0,
      via: "tx3",
    };
  }

  /** Tick every `intervalMs` until `signal` aborts. */
  async runForever(intervalMs: number, signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted) {
      try {
        const r = await this.tick();
        if (r.ran.length || r.failed.length) {
          this.log(`tick: ${r.ran.length} ran, ${r.failed.length} failed, ${r.skipped.length} waiting`);
        }
      } catch (err) {
        this.log(`tick failed: ${(err as Error).message}`);
      }
      await new Promise((res) => setTimeout(res, intervalMs));
    }
  }
}

/** Flatten nested part lists, dropping the falsy entries builders leave. */
function flat(parts: unknown): (PartEntry & { kind: string })[] {
  const out: (PartEntry & { kind: string })[] = [];
  const walk = (p: unknown) => {
    if (Array.isArray(p)) return p.forEach(walk);
    if (p && typeof p === "object") out.push(p as PartEntry & { kind: string });
  };
  walk(parts);
  return out;
}
