// Helpers for running against a local Yaci devnet: a funded throwaway wallet,
// a builder on the devnet's slot clock, and waiting for inclusion.

import {
  deserializeAddress,
  MeshWallet,
  type NetworkInput,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import { resolveNetwork } from "./node.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 90,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch {
      // not indexed yet
    }
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet");
}

export type Actor = {
  wallet: MeshWallet;
  address: string;
  keyHash: string;
};

export type Devnet = {
  provider: Pick<YaciProvider, "fetchUTxOs" | "fetchAddressUTxOs" | "get">;
  network: NetworkInput;
  builder: TxBuilder;
  actor(ada?: number): Promise<Actor>;
  /** A fresh wallet with no funds, for a recipient. */
  fresh(): Promise<Actor>;
  confirmed(txHash: string): Promise<UTxO[]>;
  utxosAt(address: string): Promise<UTxO[]>;
  /** Wait until the chain's time passes `time` (ms). */
  until(time: number): Promise<void>;
  tipTime(): Promise<number>;
};

/** The devnet faucet refuses a top-up while it is busy with another one, so
 * parallel test files retry with a short, growing pause. */
async function retry<T>(attempt: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await attempt();
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((r) => setTimeout(r, 1_000 * i));
    }
  }
}

export async function connectDevnet(indexerUrl: string, adminUrl: string): Promise<Devnet> {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  const network = await resolveNetwork(
    { network: "preprod", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: [] },
    provider,
  );
  const builder = new TxBuilder({ network, provider });

  const tipTime = async () => {
    const block = await provider.get("blocks/latest");
    return Number(block.time) * 1000;
  };

  return {
    provider,
    network,
    builder,
    async actor(ada = 10_000) {
      const topup = (address: string, n: number) =>
        retry(() => provider.addressTopup(address, String(n)));
      const words = MeshWallet.brew() as string[];
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      await topup(address, 10);
      await topup(address, ada);
      await poll(() => provider.fetchAddressUTxOs(address), (u) => u.length >= 2);
      return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
    },
    async fresh() {
      const words = MeshWallet.brew() as string[];
      const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words } });
      await wallet.init();
      const address = await wallet.getChangeAddress();
      return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
    },
    confirmed: (txHash) => poll(() => provider.fetchUTxOs(txHash), (u) => u.length > 0),
    utxosAt: (address) => provider.fetchAddressUTxOs(address),
    tipTime,
    async until(time) {
      await poll(tipTime, (t) => t > time, 180, 1000);
    },
  };
}
