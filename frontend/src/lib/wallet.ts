// Wallets: any CIP-30 wallet the browser has (Lace first), and on a devnet
// only, a throwaway test wallet kept in this tab's sessionStorage and funded
// from the devnet faucet.
//
// The builder takes a CIP-30 api object as the payer as it is: it reads the
// UTxOs and change address from it, and BuiltTx.sign() asks it to sign
// (signTx(tx, true)), so a transaction is signed by the same wallet that pays.

import { deserializeAddress, MeshWallet, type Payer, toMeshUtxo, type UTxO } from "@meshsdk/core";

import { addressToBech32 } from "./bech32.js";
import type { Chain } from "./chain.js";

export type Wallet = {
  /** "lace", another CIP-30 key, or "test". */
  id: string;
  label: string;
  icon?: string;
  payer: Payer;
  /** The change address, bech32. */
  address: string;
  /** Payment key hash of the change address. */
  keyHash: string;
  utxos(): Promise<UTxO[]>;
  test: boolean;
};

type Cip30Api = {
  getNetworkId(): Promise<number>;
  getUtxos(): Promise<string[] | undefined>;
  getChangeAddress(): Promise<string>;
  getUsedAddresses(): Promise<string[]>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
  getCollateral?(): Promise<string[] | undefined>;
};

type Cip30Entry = {
  name?: string;
  icon?: string;
  apiVersion?: string;
  enable(): Promise<Cip30Api>;
  isEnabled?(): Promise<boolean>;
};

export type InstalledWallet = { id: string; name: string; icon?: string };

function cardano(): Record<string, Cip30Entry> {
  return ((globalThis as { cardano?: Record<string, Cip30Entry> }).cardano ?? {}) as Record<string, Cip30Entry>;
}

/** CIP-30 wallets the browser has, Lace first. */
export function installedWallets(): InstalledWallet[] {
  const seen = new Set<string>();
  const out: InstalledWallet[] = [];
  for (const [id, w] of Object.entries(cardano())) {
    if (!w || typeof w !== "object" || typeof w.enable !== "function" || !w.name) continue;
    const name = w.name.trim();
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ id, name: name.charAt(0).toUpperCase() + name.slice(1), icon: w.icon });
  }
  return out.sort((a, b) => (a.id === "lace" ? -1 : b.id === "lace" ? 1 : a.name.localeCompare(b.name)));
}

/** A plain reason a wallet can not be used, thrown as an Error with `plain`. */
export class WalletProblem extends Error {
  constructor(readonly plain: string) {
    super(plain);
  }
}

const keyHashOf = (address: string) => {
  const d = deserializeAddress(address);
  if (!d.pubKeyHash) throw new WalletProblem("This wallet's address is not a key address.");
  return d.pubKeyHash;
};

export async function connectCip30(id: string, chain: Chain): Promise<Wallet> {
  const entry = cardano()[id];
  if (!entry) throw new WalletProblem("That wallet is not installed in this browser.");
  let api: Cip30Api;
  // A wallet waits for its own approval window, which can open behind the
  // browser or not at all while the wallet is locked. Give up after a minute
  // with a plain next step, rather than waiting forever.
  const label = (entry.name ?? id).trim() || "your wallet";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    api = await Promise.race([
      entry.enable(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), 60_000);
      }),
    ]);
  } catch (err) {
    // The wallet's own answer stays in the console for whoever debugs it;
    // the screen gets a plain next step (CIP-30 APIError codes).
    console.warn("[wallet] enable() refused", err);
    const code = (err as { code?: number } | null)?.code;
    const name = label.charAt(0).toUpperCase() + label.slice(1);
    let plain = `${name} did not connect. Open it from the browser toolbar, make sure it is unlocked and on Preprod, then connect again.`;
    if (err instanceof Error && err.message === "timeout")
      plain = `${name} did not answer. Open it from the browser toolbar, unlock it, approve this site, then connect again.`;
    else if (code === -3) plain = `${name} refused this site. Approve it in ${name}, or remove it from ${name}'s connected sites and connect again.`;
    else if (code === -4) plain = `${name} changed account while connecting. Connect again.`;
    throw new WalletProblem(plain);
  } finally {
    clearTimeout(timer);
  }
  let networkId: number;
  try {
    networkId = await api.getNetworkId();
  } catch {
    throw new WalletProblem("The wallet did not answer.");
  }
  if (networkId !== chain.networkId) {
    throw new WalletProblem("Your wallet is on mainnet. Switch it to Preprod and connect again.");
  }
  const address = addressToBech32(await api.getChangeAddress());
  const name = (entry.name ?? id).trim();
  return {
    id,
    label: name.charAt(0).toUpperCase() + name.slice(1),
    icon: entry.icon,
    payer: api as unknown as Payer,
    address,
    keyHash: keyHashOf(address),
    test: false,
    utxos: async () => ((await api.getUtxos()) ?? []).map((cbor) => toMeshUtxo(cbor)),
  };
}

const TEST_KEY = "heartbeat.testWallet";

/** The devnet test wallet of this tab, made on first use. */
export async function connectTestWallet(chain: Chain): Promise<Wallet> {
  if (chain.name !== "devnet") throw new WalletProblem("The test wallet only exists on a devnet.");
  let words: string[] | null = null;
  try {
    const saved = sessionStorage.getItem(TEST_KEY);
    if (saved) words = JSON.parse(saved) as string[];
  } catch {
    words = null;
  }
  if (!words || words.length < 12) {
    words = MeshWallet.brew() as string[];
    sessionStorage.setItem(TEST_KEY, JSON.stringify(words));
  }
  return testWalletFrom(chain, words);
}

/** A MeshWallet over the chain's own provider (a submit then clears its UTxO cache). */
export async function testWalletFrom(chain: Chain, words: string[]): Promise<Wallet> {
  const wallet = new MeshWallet({
    networkId: chain.networkId,
    fetcher: chain.provider,
    submitter: chain.provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return {
    id: "test",
    label: "Devnet test wallet",
    payer: wallet,
    address,
    keyHash: keyHashOf(address),
    test: true,
    utxos: async () => chain.provider.fetchAddressUTxOs(address),
  };
}

/**
 * A watch only wallet over a public address: it can read UTxOs and build a
 * transaction, never sign one. The cheat test uses it so a visitor with no
 * wallet can still see the scripts refuse a cheat.
 */
export async function watchOnly(chain: Chain, address: string, label: string): Promise<Wallet> {
  const wallet = new MeshWallet({
    networkId: chain.networkId,
    fetcher: chain.provider,
    submitter: chain.provider,
    key: { type: "address", address },
  });
  await wallet.init();
  return {
    id: "watch",
    label,
    payer: wallet,
    address,
    keyHash: keyHashOf(address),
    test: false,
    utxos: async () => chain.provider.fetchAddressUTxOs(address),
  };
}

export function forgetTestWallet() {
  sessionStorage.removeItem(TEST_KEY);
}

export const lovelaceIn = (utxos: UTxO[]) =>
  utxos.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
