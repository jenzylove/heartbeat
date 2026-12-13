// How the app reaches the chain: one provider object shared by the builder and
// any wallet, the network to build for, and the Heartbeat deployment. Nothing
// here reads Vite's environment, so the same code runs in a script.

import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  type NetworkInput,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { type Deployment, type Heartbeat, heartbeatOf } from "heartbeat-off-chain";

export type ProviderChoice =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string }
  | { kind: "demeter"; key: string }
  /** The hosted app's relay: a Blockfrost style API that holds the key on the server. */
  | { kind: "relay"; url: string }
  | { kind: "koios"; token?: string };

export type ChainProvider = BlockfrostProvider | YaciProvider | KoiosProvider;

export type Chain = {
  name: "devnet" | "preprod";
  /** How the provider is named in plain sentences: "Blockfrost didn't answer." */
  providerName: string;
  provider: ChainProvider;
  network: NetworkInput;
  builder: TxBuilder;
  networkId: 0 | 1;
  deployment: Deployment | null;
  hb: Heartbeat | null;
  /** The provider speaks the Blockfrost API, so chain history can be read. */
  history: boolean;
  /** A Blockfrost style GET (only when `history`). */
  get(path: string): Promise<any>;
  /** Chain time in ms: the latest block's time. */
  chainTime(): Promise<number>;
  /** Resolves once the transaction's outputs can be read. */
  confirmed(txHash: string, timeoutMs?: number): Promise<boolean>;
  /** Devnet only: fund an address from the faucet. */
  topup?: (address: string, ada: number) => Promise<void>;
  /** An explorer link for a transaction, or null (devnet). */
  explorer(txHash: string): string | null;
};

const demeterUrl = (key: string) => `https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`;

function createProvider(p: ProviderChoice): { provider: ChainProvider; name: string } {
  switch (p.kind) {
    case "yaci":
      return { provider: p.adminUrl ? new YaciProvider(p.url, p.adminUrl) : new YaciProvider(p.url), name: "The devnet" };
    case "blockfrost":
      return { provider: new BlockfrostProvider(p.projectId), name: "Blockfrost" };
    case "demeter":
      return { provider: new BlockfrostProvider(demeterUrl(p.key)), name: "Demeter" };
    case "relay":
      return { provider: new BlockfrostProvider(p.url), name: "The chain relay" };
    case "koios":
      return {
        // Without a token Koios's public tier answers; no Authorization header then.
        provider: p.token
          ? new KoiosProvider("preprod", p.token)
          : new (KoiosProvider as unknown as new (network: string) => KoiosProvider)("preprod"),
        name: "Koios",
      };
  }
}

/** A local devnet's own slot clock, as off-chain/src/node.ts resolveNetwork reads it. */
async function devnetNetwork(provider: YaciProvider): Promise<NetworkInput> {
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store serves no genesis: keep 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) throw new Error("The devnet has no latest block");
  return customNetwork({ name: "devnet", magic, systemStart: time * 1000 - slot * slotLengthMs, slotLengthMs, epochLength });
}

/** Whether a deployment record fits this network. */
export function deploymentFits(d: Deployment | null, name: Chain["name"]): d is Deployment {
  return !!d && d.networkId === 0 && d.network === name && !!d.job?.address;
}

export async function connectChain(opts: {
  name: Chain["name"];
  provider: ProviderChoice;
  deployment: Deployment | null;
}): Promise<Chain> {
  const { provider, name: providerName } = createProvider(opts.provider);
  const history = opts.provider.kind !== "koios";
  const network = provider instanceof YaciProvider ? await devnetNetwork(provider) : "preprod";
  const builder = new TxBuilder({ network, provider });
  const deployment = deploymentFits(opts.deployment, opts.name) ? opts.deployment : null;
  const hb = deployment ? heartbeatOf(deployment) : null;

  const get = async (path: string) => {
    if (!history) throw new Error("This provider has no Blockfrost API");
    return (provider as BlockfrostProvider | YaciProvider).get(path);
  };

  const chainTime = async (): Promise<number> => {
    if (history) {
      const b = await get("blocks/latest");
      return Number(b.time) * 1000;
    }
    const b = await (provider as KoiosProvider).fetchLatestBlock();
    const t = Number(b.time);
    return t < 1e12 ? t * 1000 : t;
  };

  const confirmed = async (txHash: string, timeoutMs = 240_000) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      try {
        if ((await provider.fetchUTxOs(txHash)).length > 0) return true;
      } catch {
        // Not indexed yet.
      }
      await new Promise((r) => setTimeout(r, 2_500));
    }
    return false;
  };

  const topup =
    provider instanceof YaciProvider && opts.provider.kind === "yaci" && opts.provider.adminUrl
      ? async (address: string, ada: number) => {
          await provider.addressTopup(address, String(ada));
        }
      : undefined;

  return {
    name: opts.name,
    providerName,
    provider,
    network,
    builder,
    networkId: 0,
    deployment,
    hb,
    history,
    get,
    chainTime,
    confirmed,
    topup,
    explorer: (txHash) => (opts.name === "preprod" ? `https://preprod.cexplorer.io/tx/${txHash}` : null),
  };
}
