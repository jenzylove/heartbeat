// Small shared pieces: the pulse mark, transaction links, notices, fields.

import { type ReactNode, useId } from "react";

import type { Stage } from "../lib/actions";
import { short } from "../lib/format";
import { useApp } from "./state";

/** The heartbeat line. `beat` animates it. */
export function Pulse({ beat = true, className = "" }: { beat?: boolean; className?: string }) {
  return (
    <svg className={`pulse ${beat ? "pulse--beat" : ""} ${className}`} viewBox="0 0 120 32" aria-hidden="true" focusable="false">
      <polyline className="pulse__base" points="0,18 34,18 42,18 48,6 56,30 63,2 70,24 75,18 120,18" />
      <polyline className="pulse__trace" points="0,18 34,18 42,18 48,6 56,30 63,2 70,24 75,18 120,18" />
    </svg>
  );
}

/** The mark: an H whose crossbar is a heartbeat. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <svg className={`logo ${className}`} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" className="logo__bg" />
      <path d="M8 6.5v19M24 6.5v19" className="logo__bars" />
      <polyline points="8,16 11.5,16 13.5,10 16.5,22.5 19.5,11.5 21.5,16 24,16" className="logo__beat" />
    </svg>
  );
}

/** A transaction hash: an explorer link on preprod, the hash alone on a devnet. */
export function TxLink({ hash, label }: { hash: string; label?: string }) {
  const { chain } = useApp();
  const url = chain?.explorer(hash) ?? null;
  const text = label ?? short(hash);
  if (!url) {
    return (
      <code className="hash" title={hash}>
        {text}
      </code>
    );
  }
  return (
    <a className="hash" href={url} target="_blank" rel="noreferrer" title={`Open ${hash} in the explorer`}>
      {text}
    </a>
  );
}

const STAGE_TEXT: Record<Stage, string> = {
  building: "Building the transaction",
  signing: "Waiting for your wallet to sign",
  sending: "Sending it to the network",
  confirming: "Sent. Waiting for the next block, usually 20 to 60 seconds on preprod",
};

export function StageLine({ stage }: { stage: Stage | null }) {
  if (!stage) return null;
  return (
    <p className="stage" role="status" aria-live="polite">
      <span className="stage__dot" aria-hidden="true" />
      {STAGE_TEXT[stage]}
    </p>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "bad" | "good"; children: ReactNode }) {
  return (
    <p className={`notice notice--${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {children}
      {typeof children === "string" && children.startsWith("Your wallet is empty") && (
        <>
          {" "}
          <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">
            Get free test ADA from the Cardano faucet
          </a>
          , pick Preprod, paste your address, and come back in a minute.
        </>
      )}
    </p>
  );
}

export function Field(props: {
  label: string;
  hint: string;
  error?: string | null;
  children: (id: string, describedBy: string) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  return (
    <div className={`field ${props.error ? "field--bad" : ""}`}>
      <label htmlFor={id}>{props.label}</label>
      {props.children(id, props.error ? `${hintId} ${errId}` : hintId)}
      <span className="field__hint" id={hintId}>
        {props.hint}
      </span>
      {props.error ? (
        <span className="field__error" id={errId}>
          {props.error}
        </span>
      ) : null}
    </div>
  );
}

/** Opens the wallet panel in the header. */
export function askWallet() {
  document.getElementById("wallet-button")?.click();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/** Under a sign button when no wallet is connected: what signing needs, in three steps. */
export function SignNote() {
  const { wallet } = useApp();
  if (wallet) return null;
  return (
    <div className="signnote">
      <p>
        <strong>You sign once, with a Cardano wallet on the Preprod test network.</strong> Pressing the button opens the wallet
        choice. Nothing here uses real money.
      </p>
      <ol>
        <li>
          Install <a href="https://www.lace.io" target="_blank" rel="noreferrer">Lace</a> and switch it to Preprod in its settings.
        </li>
        <li>
          Get free test ADA from the{" "}
          <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer">
            Cardano testnet faucet
          </a>
          .
        </li>
        <li>Come back and press the button. The wallet asks you to approve this site, then to sign.</li>
      </ol>
    </div>
  );
}

/** Shown where a screen needs the deployment, a wallet or both. */
export function Needs({ wallet = false, children }: { wallet?: boolean; children: ReactNode }) {
  const app = useApp();
  if (app.chainState.status === "loading") return <p className="muted">Reaching the chain…</p>;
  if (app.chainState.status === "failed") {
    return (
      <div className="stack">
        <Notice tone="bad">{app.chainState.message}</Notice>
        <button className="btn btn--ghost" onClick={app.retryChain}>
          Try again
        </button>
      </div>
    );
  }
  if (!app.chain?.hb) return <Notice>Heartbeat is not deployed on this network yet.</Notice>;
  if (wallet && !app.wallet) return <ConnectHint />;
  return <>{children}</>;
}

export function ConnectHint() {
  const { chain } = useApp();
  return (
    <div className="connect-hint">
      <p>Connect a wallet to go on.</p>
      <p className="muted">
        {chain?.name === "devnet"
          ? "On this devnet, the test wallet is the quickest: it is funded for you."
          : "Lace works best. Set it to Preprod and hold some test ADA."}
      </p>
      <button className="btn" onClick={() => document.getElementById("wallet-button")?.click()}>
        Connect a wallet
      </button>
    </div>
  );
}

export function SectionTitle({ index, children, sub }: { index: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <header className="section-title">
      <span className="section-title__index" aria-hidden="true">
        {index}
      </span>
      <div>
        <h1>{children}</h1>
        {sub ? <p className="lede">{sub}</p> : null}
      </div>
    </header>
  );
}
