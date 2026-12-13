// Chain history for the network page, read through a Blockfrost style API
// (Blockfrost, Demeter, or a devnet's Yaci Store): recent runs with their
// lateness, and bond slashes.
//
// A run is a transaction that spends a job UTxO and, in the same transaction,
// an input of the job's target script. Its lateness is the block time minus
// the spent job datum's due time.

import { deserializeAddress } from "@meshsdk/core";
import { decodeBondDatum, decodeJobDatum, dueOf, type Heartbeat, VESTING_HASH } from "heartbeat-off-chain";

import type { Chain } from "./chain.js";
import { httpStatus } from "./errors.js";

type BfAmount = { unit: string; quantity: string };
type BfIo = { address: string; amount: BfAmount[]; inline_datum: string | null; tx_hash?: string; output_index?: number };
type BfUtxos = { hash: string; inputs: BfIo[]; outputs: BfIo[] };
type BfAddressTx = { tx_hash: string; block_time: number; block_height?: number };

export type RunRecord = {
  txHash: string;
  /** Block time, ms. */
  time: number;
  job: string;
  kind: "vesting" | "library";
  due: number;
  /** time - due, ms. */
  late: number;
  fee: bigint;
  /** Jobs run in the same transaction (a grouped run has more than one). */
  group: number;
  /** The whole transaction's network fee, when the provider gives it. */
  txFee: bigint | null;
};

export type SlashRecord = {
  txHash: string;
  time: number;
  operator: string;
  penalty: bigint;
  toOwner: bigint;
};

export type History = { runs: RunRecord[]; slashes: SlashRecord[] };

const lovelace = (io: BfIo) => BigInt(io.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

function scriptHashOf(address: string): string | null {
  try {
    return deserializeAddress(address).scriptHash || null;
  } catch {
    return null;
  }
}

const utxoCache = new Map<string, Promise<BfUtxos>>();

function txUtxos(chain: Chain, hash: string): Promise<BfUtxos> {
  let p = utxoCache.get(hash);
  if (!p) {
    p = chain.get(`txs/${hash}/utxos`) as Promise<BfUtxos>;
    p.catch(() => utxoCache.delete(hash));
    utxoCache.set(hash, p);
  }
  return p;
}

async function recentTxs(chain: Chain, address: string, count: number): Promise<BfAddressTx[]> {
  try {
    const txs = (await chain.get(`addresses/${address}/transactions?order=desc&count=${count}`)) as BfAddressTx[];
    return Array.isArray(txs) ? txs : [];
  } catch (err) {
    // An address the indexer has never seen answers 404: no history yet.
    if (httpStatus(err) === 404) return [];
    throw err;
  }
}

function isJobInput(hb: Heartbeat, io: BfIo): boolean {
  return io.address === hb.jobAddress && !!io.inline_datum && io.amount.some((a) => a.unit.startsWith(hb.jobHash) && a.unit !== "lovelace");
}

const feeCache = new Map<string, Promise<bigint | null>>();

function txFee(chain: Chain, hash: string): Promise<bigint | null> {
  let p = feeCache.get(hash);
  if (!p) {
    p = (chain.get(`txs/${hash}`) as Promise<{ fees?: string }>).then(
      (t) => (t?.fees ? BigInt(t.fees) : null),
      () => null,
    );
    feeCache.set(hash, p);
  }
  return p;
}

export async function readHistory(chain: Chain, count = 15): Promise<History> {
  const hb = chain.hb;
  const d = chain.deployment;
  if (!hb || !d || !chain.history) return { runs: [], slashes: [] };

  const runs: RunRecord[] = [];
  // Read every transaction's inputs at once; one by one is slow on a public relay.
  const jobTxs = await recentTxs(chain, hb.jobAddress, count);
  const jobUtxos = await Promise.all(jobTxs.map((t) => txUtxos(chain, t.tx_hash)));
  for (const [k, t] of jobTxs.entries()) {
    const u = jobUtxos[k];
    const spentScripts = new Set(u.inputs.map((i) => scriptHashOf(i.address)).filter(Boolean) as string[]);
    const jobInputs = u.inputs.filter((i) => isJobInput(hb, i));
    const fee = jobInputs.length > 0 ? await txFee(chain, t.tx_hash) : null;
    for (const input of jobInputs) {
      try {
        const datum = decodeJobDatum(input.inline_datum!);
        if (!spentScripts.has(datum.targetScript)) continue; // a create, top up or cancel
        const name = input.amount.find((a) => a.unit.startsWith(hb.jobHash))!.unit.slice(hb.jobHash.length);
        const due = Number(dueOf(datum.schedule));
        const time = t.block_time * 1000;
        runs.push({
          txHash: t.tx_hash,
          time,
          job: name,
          kind: datum.targetScript === VESTING_HASH ? "vesting" : "library",
          due,
          late: Math.max(0, time - due),
          fee: datum.fee,
          group: 0,
          txFee: fee,
        });
      } catch {
        // Not a job datum.
      }
    }
  }

  // A grouped run spends several jobs: count the runs that share a hash.
  const perTx = new Map<string, number>();
  for (const r of runs) perTx.set(r.txHash, (perTx.get(r.txHash) ?? 0) + 1);
  for (const r of runs) r.group = perTx.get(r.txHash)!;

  const slashes: SlashRecord[] = [];
  const ownerShare = BigInt(d.roster.ownerShare);
  for (const t of await recentTxs(chain, d.bonds.address, count)) {
    const u = await txUtxos(chain, t.tx_hash);
    if (!u.inputs.some((i) => isJobInput(hb, i))) continue; // exits and withdrawals spend no job
    for (const bond of u.inputs.filter((i) => i.address === d.bonds.address && i.inline_datum)) {
      try {
        const datum = decodeBondDatum(bond.inline_datum!);
        const left = u.outputs.find((o) => o.address === d.bonds.address && o.inline_datum === bond.inline_datum);
        const penalty = lovelace(bond) - (left ? lovelace(left) : 0n);
        slashes.push({
          txHash: t.tx_hash,
          time: t.block_time * 1000,
          operator: datum.operator,
          penalty,
          toOwner: (penalty * ownerShare) / 100n,
        });
      } catch {
        // Not a bond datum.
      }
    }
  }
  return { runs, slashes };
}
