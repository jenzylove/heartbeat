import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from "react";

import { plainError } from "../lib/errors";
import { ada, short } from "../lib/format";
import { installedWallets, lovelaceIn } from "../lib/wallet";
import { CheatScreen } from "./cheat";
import { Logo, Pulse } from "./common";
import { CreateScreen } from "./create";
import { HomeScreen } from "./home";
import { MyJobsScreen } from "./myjobs";
import { NetworkScreen } from "./network";
import { PayMeScreen } from "./payme";
import { TeamsScreen } from "./teams";
import { AppProvider, type Route, useApp } from "./state";

const NAV: { route: Route; label: string }[] = [
  { route: "teams", label: "For teams" },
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
            <Logo />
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
        {route === "teams" && <TeamsScreen />}
        {route === "payme" && <PayMeScreen />}
        {route === "create" && <CreateScreen />}
        {route === "jobs" && <MyJobsScreen />}
        {route === "network" && <NetworkScreen />}
        {route === "cheat" && <CheatScreen />}
      </main>
      <Footer />
    </>
  );
}

const REPO = "https://github.com/jenzylove/heartbeat";
const ADDR = "https://preprod.cardanoscan.io/address/";

function Footer() {
  const { go } = useApp();
  const to = (r: Route) => (e: ReactMouseEvent) => {
    e.preventDefault();
    go(r);
  };
  return (
    <footer className="foot2">
      <div className="foot2__top">
        <div className="foot2__brand">
          <div className="brand">
            <Logo />
            <span className="brand__name">heartbeat</span>
          </div>
          <p>Contracts that keep time. A bot is paid only when your contract moves.</p>
          <p className="muted small">Preprod test network. Test ADA only, nothing here touches mainnet.</p>
        </div>
        <nav className="foot2__col" aria-label="App">
          <h4>App</h4>
          <a href="#/payme" onClick={to("payme")}>Pay me every 2 minutes</a>
          <a href="#/create" onClick={to("create")}>Create a job</a>
          <a href="#/jobs" onClick={to("jobs")}>My jobs</a>
          <a href="#/network" onClick={to("network")}>Network</a>
          <a href="#/cheat" onClick={to("cheat")}>Cheat test</a>
        </nav>
        <nav className="foot2__col" aria-label="Build">
          <h4>Build</h4>
          <a href={REPO} target="_blank" rel="noreferrer">Source code</a>
          <a href={`${REPO}/blob/main/spec/heartbeat.md`} target="_blank" rel="noreferrer">Protocol spec</a>
          <a href={`${REPO}/blob/main/docs/THREAT_MODEL.md`} target="_blank" rel="noreferrer">Threat model</a>
          <a href={`${REPO}/blob/main/docs/REVIEW.md`} target="_blank" rel="noreferrer">Security review</a>
          <a href={`${REPO}/actions/workflows/ci.yml`} target="_blank" rel="noreferrer">Tests (CI)</a>
        </nav>
        <nav className="foot2__col" aria-label="Contracts on preprod">
          <h4>On preprod</h4>
          <a className="mono" href={`${ADDR}addr_test1wp8s5m5kf2ju6k6cxtkqv3wrx5u3tyuw89c02pywmshc27g3s96uu`} target="_blank" rel="noreferrer">Job script ↗</a>
          <a className="mono" href={`${ADDR}addr_test1wr2w4n0eys6yhj8gukrzuremfk2mvsve5gyptxvh2crnglgg6jz5u`} target="_blank" rel="noreferrer">Bonds ↗</a>
          <a className="mono" href={`${ADDR}addr_test1wr6q6drswnl0m2vgglaux5sn7s646mftu45qtghg0d69tygl4ydza`} target="_blank" rel="noreferrer">Roster ↗</a>
          <a className="mono" href={`${ADDR}addr_test1qqjzy0fgmmd293gzdhsd66awqhtkle9skdzs4hd8ymad03qqhn4nxma5uu6gpyl4mmmp4phpezendaz88ah264vx7aks28hf3q`} target="_blank" rel="noreferrer">Hosted bot ↗</a>
        </nav>
      </div>
      <div className="foot2__credit">
        <p>© 2026 Heartbeat</p>
        <p className="foot2__live">
          <span className="h3__dot" /> Live on preprod
          <a href={REPO} target="_blank" rel="noreferrer">GitHub ↗</a>
        </p>
      </div>
      <div className="foot2__word" aria-hidden="true">heartbeat</div>
    </footer>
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
