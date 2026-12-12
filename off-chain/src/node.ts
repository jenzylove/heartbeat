import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  NetworkInput,
  YaciProvider,
} from "@meshsdk/core";


// Node-only helpers: reading configuration from the environment and wiring up a
// provider + wallet. Importing this in a browser bundle would pull in `node:fs`
// (via dotenv); frontends import the package root ("." → ./contract), which
// already carries the bundled blueprint, and build their own BrowserWallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

// A Blockfrost-compatible API: blockfrost.io with a project id, or Demeter's,
// authenticated by the key in the hostname.
const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

// How this project reaches the chain. The choice is driven entirely by the
// shared ../.env, which is the cardano-init interface contract's connection
// seam — this code never names the tool that wrote it:
//
//   • INDEXER_URL set → a local devnet is up (e.g. Yaci DevKit). Use a
//     YaciProvider against its Blockfrost-compatible API; no API key is
//     needed, and the devnet's faucet (YACI_ADMIN_URL) can fund wallets.
//   • INDEXER_URL absent → Blockfrost (BLOCKFROST_PROJECT_ID), Demeter's
//     Blockfrost-compatible API (DEMETER_API_KEY), or with neither, Koios,
//     whose public tier needs no key (KOIOS_TOKEN is optional).
export type ChainProvider = BlockfrostProvider | YaciProvider | KoiosChain;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string }
  | { kind: "blockfrost-id"; projectId: string }
  | { kind: "koios"; network: Network; token?: string };

/**
 * Koios, with the few Blockfrost style reads the bot and the command line make
 * (`blocks/latest`, `scripts/{hash}/cbor`), so every caller sees one API.
 */
export class KoiosChain extends KoiosProvider {
  private readonly base: string;
  private readonly token?: string;

  constructor(network: Network, token?: string) {
    // Koios names mainnet "api".
    const host = (network === "mainnet" ? "api" : network) as "api" | "preprod" | "preview";
    // Without a token, Mesh sends no Authorization header: the public tier.
    if (token) super(host, token);
    else super(...([host] as unknown as [typeof host, string]));
    this.base = `https://${host}.koios.rest/api/v1`;
    this.token = token;
  }

  private async call(path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.base}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Koios answered ${res.status} for ${path}`);
    return res.json();
  }

  /**
   * Koios's public submit relay sometimes cannot reach its own node and
   * answers 400 with TxSubmitConnectionError: the transaction never got to a
   * ledger. Sending the same bytes again is safe (the same transaction can
   * land at most once), so retry a few times before giving up.
   */
  override async submitTx(tx: string): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await super.submitTx(tx);
      } catch (error) {
        const text = (() => {
          try {
            return typeof error === "string" ? error : JSON.stringify(error) + String(error);
          } catch {
            return String(error);
          }
        })();
        const relayDown = /TxSubmitConnectionError|ECONNRESET|ETIMEDOUT|fetch failed|\b50[234]\b/.test(text);
        if (!relayDown || attempt >= 6) throw error;
        await new Promise((r) => setTimeout(r, 3_000 * attempt));
      }
    }
  }

  async get(path: string): Promise<any> {
    if (path === "blocks/latest") {
      const [tip] = (await this.call("tip")) as { block_time: number; abs_slot: number; block_height: number }[];
      if (!tip) throw new Error("Koios returned no tip");
      return { time: tip.block_time, slot: tip.abs_slot, height: tip.block_height };
    }
    const script = /^scripts\/([0-9a-f]{56})\/cbor$/.exec(path);
    if (script) {
      const [info] = (await this.call("script_info", { _script_hashes: [script[1]] })) as { bytes?: string }[];
      if (!info?.bytes) throw new Error(`Koios has no script ${script[1]}`);
      return { cbor: info.bytes };
    }
    throw new Error(`Koios has no equivalent of ${path}`);
  }
}

export type HeartbeatEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
};

export type EnvResult =
  | { ok: true; env: HeartbeatEnv }
  | { ok: false; missing: string[] };

/**
 * Load configuration from the environment. Reads the given dotenv files (the
 * shared `../.env` for CARDANO_NETWORK + the infrastructure connection details,
 * and the gitignored `.env.local` for secrets) without overriding anything
 * already set in `process.env`.
 *
 * Connecting to a local devnet (INDEXER_URL set): requires MNEMONIC.
 * Connecting to a public network (INDEXER_URL absent): BLOCKFROST_PROJECT_ID,
 * DEMETER_API_KEY, or neither for Koios (KOIOS_TOKEN optional), and
 * MNEMONIC. CARDANO_NETWORK is optional (preview | preprod | mainnet;
 * default preprod).
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS))
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  // The connection seam: a local devnet (INDEXER_URL) wins over Demeter.
  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const projectId = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    const koiosToken = (process.env.KOIOS_TOKEN ?? "").trim();
    const net = network in NETWORK_IDS ? network : "preprod";
    if (projectId) {
      provider = { kind: "blockfrost-id", projectId };
    } else if (apiKey) {
      provider = { kind: "blockfrost", url: demeterUrl(net, apiKey) };
    } else {
      // No key at all: Koios's public tier.
      provider = { kind: "koios", network: net, token: koiosToken || undefined };
    }
  }

  // A signing wallet is needed in both modes.
  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
    },
  };
}

/** Construct the chain provider described by the resolved environment. */
export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    // Two-arg form wires up the faucet/topup admin API when available.
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  if (config.kind === "blockfrost-id") return new BlockfrostProvider(config.projectId);
  if (config.kind === "koios") return new KoiosChain(config.network, config.token);
  // A URL (not a project id) selects Mesh's custom-endpoint mode.
  return new BlockfrostProvider(config.url);
}

/**
 * The network to build for. A public network is known by name. A local
 * devnet is described as a `customNetwork` with its own slot clock (it
 * restarts with a new genesis): its slot length and epoch length from the
 * indexer's `/genesis` when it serves one (else 1 s slots), and its start from
 * the latest block's time and slot.
 */
export async function resolveNetwork(
  env: HeartbeatEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store): keep the devnet default of 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/**
 * A provider and a mnemonic-backed wallet sharing it, plus the network to
 * build for. The wallet and builder share one provider object on purpose:
 * MeshWallet caches its UTxOs for 10 s and a submit through the same provider
 * clears that cache.
 */
export async function connectFromEnv(env: HeartbeatEnv): Promise<{
  provider: ChainProvider;
  wallet: MeshWallet;
  network: NetworkInput;
}> {
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return { provider, wallet, network: await resolveNetwork(env, provider) };
}

/**
 * On a local Yaci devnet, fund an address from the built-in faucet so a fresh
 * wallet has something to spend. No-op on Demeter (use a pre-funded wallet
 * there). Requires YACI_ADMIN_URL to have been published to ../.env by the
 * devnet's `just dev`.
 *
 * `ada` is the amount in **ADA** (Yaci's topup unit), not lovelace.
 */
export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
