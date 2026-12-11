// A local Dolos devnet, for runs built from the Tx3 templates. Dolos serves
// the TRP endpoint the templates resolve against, and a Blockfrost style API
// that MeshJS reads and submits through. It runs the config `trix devnet`
// writes (templates/heartbeat/dolos-devnet, see the README there).
//
// The devnet is an emulator: it makes a block every 5 seconds, its clock is
// the genesis start plus the slot, and its one funded UTxO belongs to the
// TEST ONLY faucet key below. Never use that key for anything else.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import {
  BlockfrostProvider,
  cst,
  customNetwork,
  deserializeAddress,
  MeshWallet,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import { Ed25519Signer, Party, PollConfig, type ResolvedTx } from "tx3-sdk";

import { type Actor, type Devnet, poll } from "./devnet.js";
import { Client } from "./tx3/client/heartbeat/protocol.js";

/** TEST ONLY: the devnet faucet's key, funded by the devnet genesis. */
const FAUCET_KEY = "d0570a8c28e1692bbcacbf33be44d336a9d31217670c40df58d963df13722564";
const FAUCET_ADDRESS = "addr_test1vpcvgud0ak9ypkl2w6r8kxln6n4hk475zfvkvz90erp4jhgzt2jtr";

export const DOLOS_DIR = new URL("../templates/heartbeat/dolos-devnet/", import.meta.url).pathname;
export const TRP_URL = "http://127.0.0.1:8164";
export const MINIBF_URL = "http://127.0.0.1:3164";

/** The dolos binary: $DOLOS_BIN, the Tx3 toolchain's, or the one on PATH. */
export function dolosBinary(): string | null {
  const candidates = [
    process.env.DOLOS_BIN,
    join(homedir(), ".tx3", "stable", "bin", "dolos"),
    ...(process.env.PATH ?? "").split(":").map((d) => join(d, "dolos")),
  ];
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

const up = async () => {
  try {
    return (await fetch(`${MINIBF_URL}/blocks/latest`)).ok;
  } catch {
    return false;
  }
};

/** Start a fresh devnet, or use the one already listening. Returns a stop. */
export async function startDolos(): Promise<() => void> {
  if (await up()) return () => {};
  const bin = dolosBinary();
  if (!bin) throw new Error("dolos is not installed");
  rmSync(join(DOLOS_DIR, "data"), { recursive: true, force: true });
  const child: ChildProcess = spawn(bin, ["daemon"], { cwd: DOLOS_DIR, stdio: "ignore" });
  await poll(up, (ok) => ok, 60, 500);
  return () => {
    child.kill("SIGTERM");
  };
}

/** An actor on the Dolos devnet: a MeshWallet and the same key as a Tx3 party. */
export type DolosActor = Actor & { priv: string; party: Party };

export type DolosNet = Omit<Devnet, "actor" | "fresh"> & {
  provider: TrpSubmitProvider;
  actor(ada?: number): Promise<DolosActor>;
  fresh(): Promise<DolosActor>;
  /** Pay `lovelace` from the faucet. */
  pay(address: string, lovelace: bigint): Promise<void>;
  /** Sign a resolved Tx3 transaction with its signer parties, submit it and wait. */
  submitTx3(tx: ResolvedTx): Promise<string>;
  /** Register a script stake credential with a legacy certificate (no witness). */
  registerScript(payer: DolosActor, scriptHash: string): Promise<void>;
};

export function connectDolos(): DolosNet {
  const genesis = JSON.parse(readFileSync(join(DOLOS_DIR, "shelley.json"), "utf8"));
  const systemStart = Date.parse(genesis.systemStart);
  const provider = new TrpSubmitProvider(MINIBF_URL);
  const network = customNetwork({
    name: "dolos-devnet",
    systemStart,
    slotLengthMs: genesis.slotLength * 1000,
    epochLength: genesis.epochLength,
  });
  const builder = new TxBuilder({ network, provider });
  const tipTime = async () => Number((await provider.get("blocks/latest")).slot) * 1000 + systemStart;
  const faucet = Party.signer(Ed25519Signer.fromHex(FAUCET_ADDRESS, FAUCET_KEY));
  const confirmed = (txHash: string) =>
    poll(
      () => provider.fetchUTxOs(txHash).catch(() => [] as UTxO[]),
      (u) => u.length > 0,
      90,
      1000,
    );

  async function fresh(): Promise<DolosActor> {
    const priv = randomBytes(32).toString("hex");
    const wallet = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "cli", payment: "5820" + priv },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    return {
      wallet,
      address,
      keyHash: deserializeAddress(address).pubKeyHash,
      priv,
      party: Party.signer(Ed25519Signer.fromHex(address, priv)),
    };
  }

  async function pay(address: string, lovelace: bigint) {
    const client = new Client({ endpoint: TRP_URL }, "local").withFaucet(faucet);
    const tx = await client
      .devnetPay({ destination: address, quantity: Number(lovelace) } as never)
      .env(DUMMY_ENV)
      .resolve();
    await (await (await tx.sign()).submit()).waitForConfirmed(new PollConfig(90, 1000));
  }

  return {
    provider,
    network,
    builder,
    tipTime,
    confirmed,
    utxosAt: (address) => provider.fetchAddressUTxOs(address),
    async until(time) {
      await poll(tipTime, (t) => t > time, 240, 1000);
    },
    fresh,
    pay,
    async actor(ada = 1_000) {
      const a = await fresh();
      // Two UTxOs: one to spend, one left for collateral.
      await pay(a.address, 10_000_000n);
      await pay(a.address, BigInt(ada) * 1_000_000n);
      return a;
    },
    async submitTx3(tx) {
      const submitted = await (await tx.sign()).submit();
      await submitted.waitForConfirmed(new PollConfig(90, 1000));
      await confirmed(tx.hash);
      return tx.hash;
    },
    async registerScript(payer, scriptHash) {
      // MeshJS registers a script credential with the Conway certificate,
      // which carries the script as a witness; Dolos does not count
      // certificate scripts as needed (see templates/heartbeat/main.tx3), so
      // use the legacy certificate, which needs no witness.
      const S = cst.Serialization;
      const fee = 500_000n;
      const utxos = await provider.fetchAddressUTxOs(payer.address);
      const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity);
      const input = utxos
        .filter((u) => u.output.amount.length === 1)
        .reduce((a, b) => (lovelaceOf(b) > lovelaceOf(a) ? b : a));
      // Dolos takes no deposit for this certificate in its value check (it
      // refuses the transaction when the deposit is left out of the change).
      const deposit = 0n;
      const certs = S.CborSet.fromCore([], S.Certificate.fromCore);
      certs.setValues([
        S.Certificate.newStakeRegistration(
          new S.StakeRegistration({ type: cst.CredentialType.ScriptHash, hash: cst.Hash28ByteBase16(scriptHash) }),
        ),
      ]);
      const inputs = S.CborSet.fromCore([], S.TransactionInput.fromCore);
      inputs.setValues([new S.TransactionInput(cst.TransactionId(input.input.txHash), BigInt(input.input.outputIndex))]);
      const body = new S.TransactionBody(
        inputs,
        [new S.TransactionOutput(cst.Address.fromBech32(payer.address), new S.Value(lovelaceOf(input) - fee - deposit))],
        fee,
      );
      body.setCerts(certs);
      const unsigned = new S.Transaction(body, new S.TransactionWitnessSet()).toCbor();
      const signed = await payer.wallet.signTx(unsigned, false);
      const hash = await provider.submitTx(signed);
      await confirmed(hash);
    },
  };
}

/** Reads through mini-Blockfrost; submits through TRP, which says why a
 * transaction is refused (mini-Blockfrost answers a bare 400). */
class TrpSubmitProvider extends BlockfrostProvider {
  override async submitTx(tx: string): Promise<string> {
    const res = await fetch(TRP_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "trp.submit",
        params: { tx: { content: tx, contentType: "hex" }, witnesses: [] },
      }),
    });
    const body = (await res.json()) as { result?: { hash: string }; error?: { message: string } };
    if (body.error) throw new Error(body.error.message);
    return body.result!.hash;
  }
}

/** Env values for templates that read none of them (the faucet payment). */
const DUMMY_ENV = {
  job_hash: "00",
  job_script: "00",
  cut_bps: 0,
  vesting_script: "00",
  auto_apply_ref: `${"00".repeat(32)}#0`,
  auto_apply_reward: "00",
};
