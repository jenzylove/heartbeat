import { useEffect, useRef, useState } from "react";

import { plainError } from "../lib/errors";
import { ada, short } from "../lib/format";
import { installedWallets, lovelaceIn } from "../lib/wallet";
import { CheatScreen } from "./cheat";
import { Pulse } from "./common";
import { CreateScreen } from "./create";
import { HomeScreen } from "./home";
import { MyJobsScreen } from "./myjobs";
import { NetworkScreen } from "./network";
import { PayMeScreen } from "./payme";
import { AppProvider, type Route, useApp } from "./state";

const NAV: { route: Route; label: string }[] = [
  { route: "payme", label: "Pay me" },
  { route: "create", label: "Create a job" },
  { route: "jobs", label: "My jobs" },
  { route: "network", label: "Network" },
  { route: "cheat", label: "Cheat test" },
];

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}

function Shell() {
  const { route, go, chain } = useApp();
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <div className="top__row">
          <a
            className="brand"
            href="#/"
            onClick={(e) => {
              e.preventDefault();
              go("home");
            }}
          >
            <Pulse />
            <span className="brand__name">heartbeat</span>
          </a>
          <span className={`net net--${chain?.name ?? "preprod"}`} title="The network this page reads and writes">
            {chain?.name ?? "…"}
          </span>
          <WalletButton />
        </div>
        <nav className="tabs" aria-label="Screens">
          {NAV.map((n) => (
            <a
              key={n.route}
              href={`#/${n.route}`}
              className={`tabs__item ${route === n.route ? "is-on" : ""}`}
              aria-current={route === n.route ? "page" : undefined}
            >
              {n.label}
            </a>
          ))}
        </nav>
      </header>
      <main id="main" className="main" tabIndex={-1}>
        {route === "home" && <HomeScreen />}
        {route === "payme" && <PayMeScreen />}
        {route === "create" && <CreateScreen />}
        {route === "jobs" && <MyJobsScreen />}
        {route === "network" && <NetworkScreen />}
        {route === "cheat" && <CheatScreen />}
      </main>
      <footer className="foot">
        <Pulse beat={false} />
        <p>Paid only when the contract moves. Test ADA only, nothing here touches mainnet.</p>
      </footer>
    </>
  );
}

function WalletButton() {
  const app = useApp();
  const { wallet, chain } = app;
  const [open, setOpen] = useState(false);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [funding, setFunding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wallet) {
      setBalance(null);
      return;
    }
    let live = true;
    const read = () =>
      wallet
        .utxos()
        .then((u) => live && setBalance(lovelaceIn(u)))
        .catch(() => undefined);
    read();
    const t = setInterval(read, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [wallet, app.version]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const fund = async () => {
    if (!wallet || !chain?.topup) return;
    setFunding(true);
    setNote(null);
    try {
      await chain.topup(wallet.address, 100);
      setNote("100 test ADA are on the way.");
      setTimeout(() => app.bump(), 3000);
    } catch (err) {
      setNote(plainError(err, "The devnet faucet"));
    } finally {
      setFunding(false);
    }
  };

  // A new test wallet starts empty: fund it once.
  const funded = useRef(new Set<string>());
  useEffect(() => {
    if (!wallet?.test || balance !== 0n || !chain?.topup || funded.current.has(wallet.address)) return;
    funded.current.add(wallet.address);
    void fund();
  }, [wallet, balance]);

  const wallets = installedWallets();
  return (
    <div className="wallet" ref={panel}>
      <button
        id="wallet-button"
        className={`btn ${wallet ? "btn--ghost" : ""} wallet__button`}
        aria-expanded={open}
        aria-controls="wallet-panel"
        onClick={() => setOpen((o) => !o)}
        disabled={!chain}
      >
        {wallet ? (
          <>
            <span className="wallet__dot" aria-hidden="true" />
            {short(wallet.address, 9, 4)}
          </>
        ) : (
          "Connect wallet"
        )}
      </button>
      {open && (
        <div id="wallet-panel" className="wallet__panel" role="dialog" aria-label="Wallet">
          {wallet ? (
            <div className="stack">
              <p className="wallet__label">{wallet.label}</p>
              <p className="mono wallet__addr">{wallet.address}</p>
              <p>
                Balance <strong className="mono">{balance === null ? "…" : ada(balance)}</strong>
              </p>
              {wallet.test && chain?.topup ? (
                <button className="btn btn--ghost" onClick={fund} disabled={funding}>
                  {funding ? "Asking the faucet…" : "Add 100 test ADA"}
                </button>
              ) : null}
              {wallet.test ? <p className="muted small">A throwaway key kept in this tab only. Closing the tab forgets it.</p> : null}
              {note ? <p className="small">{note}</p> : null}
              <button className="btn btn--ghost" onClick={() => { app.disconnect(); setOpen(false); }}>
                Disconnect
              </button>
            </div>
          ) : (
            <div className="stack">
              <p className="wallet__label">Choose a wallet</p>
              {wallets.map((w) => (
                <button key={w.id} className="wallet__choice" onClick={() => app.connect(w.id).then(() => setOpen(false))} disabled={app.connecting}>
                  {w.icon ? <img src={w.icon} alt="" width={22} height={22} /> : <span className="wallet__noicon" aria-hidden="true" />}
                  {w.name}
                </button>
              ))}
              {chain?.name === "devnet" ? (
                <button className="wallet__choice" onClick={() => app.connect("test").then(() => setOpen(false))} disabled={app.connecting}>
                  <Pulse beat={false} className="wallet__pulse" />
                  Devnet test wallet
                </button>
              ) : null}
              {wallets.length === 0 && chain?.name !== "devnet" ? (
                <p className="muted small">No Cardano wallet in this browser. Install Lace, set it to Preprod, then reload.</p>
              ) : null}
              {app.connecting ? <p className="small">Waiting for your wallet. If nothing opens, click its icon in the browser toolbar to unlock it and approve.</p> : null}
              {app.walletError ? <p className="field__error">{app.walletError}</p> : null}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
