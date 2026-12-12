// Every failure the app can meet, as one plain sentence. Raw errors, codes
// and JSON never reach the screen.

import { TxBuildError, TxError, TxPlanError } from "@meshsdk/core";

import { WalletProblem } from "./wallet.js";

/** A failure the app already put in plain words. */
export class Plain extends Error {
  constructor(readonly plain: string) {
    super(plain);
  }
}

/** The scripts refused a transaction while it was being built. */
export function isRefusal(err: unknown): boolean {
  return TxBuildError.is(err, "EVALUATION_FAILED");
}

/** Which parts failed evaluation: "spend", "withdrawal", "mint"... */
export function failedParts(err: unknown): string[] {
  if (!TxBuildError.is(err, "EVALUATION_FAILED")) return [];
  return err.details.failures.map((f) => f.part);
}

function looksLikeNetwork(err: unknown): boolean {
  const e = err as { message?: string; code?: string; status?: number; name?: string } | null;
  const text = `${e?.message ?? ""} ${e?.code ?? ""} ${e?.name ?? ""}`;
  return /network|fetch|ECONN|ETIMEDOUT|timeout|socket|axios|status code (4|5)\d\d|503|502|504|429/i.test(text);
}

/** The HTTP status of a provider failure, when it says. */
export function httpStatus(err: unknown): number | null {
  if (typeof err === "string") {
    try {
      const s = (JSON.parse(err) as { status?: number }).status;
      return typeof s === "number" ? s : null;
    } catch {
      return null;
    }
  }
  const s = (err as { status?: number; response?: { status?: number } } | null)?.status ?? (err as { response?: { status?: number } } | null)?.response?.status;
  return typeof s === "number" ? s : null;
}

export function plainError(err: unknown, providerName = "The provider"): string {
  if (err instanceof Plain || err instanceof WalletProblem) return err.plain;
  if (TxError.is(err)) {
    const code = (err as { code: string }).code;
    switch (code) {
      case "SIGN_DECLINED":
        return "The wallet did not sign.";
      case "SIGNER_FAILED":
        return "The wallet could not sign. Try again.";
      case "WALLET_FAILED":
        return "The wallet did not answer. Unlock it and try again.";
      case "INSUFFICIENT_FUNDS":
        return "Your wallet does not have enough ADA for this.";
      case "INSUFFICIENT_COLLATERAL":
        return "Your wallet needs a plain ADA output of 5 ADA or more to put up as collateral.";
      case "NETWORK_MISMATCH":
        return "Your wallet is on another network. Switch it to Preprod.";
      case "PROVIDER_FAILED":
      case "UTXO_NOT_FOUND":
      case "MISSING_PARAMETER":
        return `${providerName} didn't answer. Try again in a minute.`;
      case "EVALUATION_FAILED":
        return "The contracts refused this transaction.";
      case "REJECTED":
        return "The network refused the transaction. Nothing was spent.";
      case "SUBMIT_FAILED":
        return `${providerName} did not take the transaction. Try again in a minute.`;
      case "NOT_YET_VALID":
        return "The chain is a few seconds behind. Try again in a moment.";
      case "MISSING_SIGNATURES":
        return "The wallet did not sign every part of the transaction.";
      case "TX_TOO_LARGE":
        return "This transaction is too large for one block.";
      case "OUTPUT_BELOW_MIN_COIN":
        return "One of the amounts is below the minimum the chain allows.";
      default:
        if (TxPlanError.is(err)) return "The transaction did not go through. Try again.";
        return "The transaction could not be built. Check the values and try again.";
    }
  }
  // Mesh's providers throw their HTTP failures as JSON text.
  if (typeof err === "string") return `${providerName} didn't answer. Try again in a minute.`;
  if (looksLikeNetwork(err)) {
    // Koios's public tier sends no CORS header on its answers, so a browser
    // sees every call fail; retrying will not help, a key will.
    if (providerName === "Koios")
      return "Koios is not answering this browser. Add a Demeter or Blockfrost preprod key to frontend/.env.local and restart the app.";
    return `${providerName} didn't answer. Try again in a minute.`;
  }
  return "Something went wrong. Try again.";
}
