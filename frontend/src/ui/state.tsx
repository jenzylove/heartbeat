// App wide state: the chain connection, the wallet, a ticking clock and the
// current route.

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { appConfig } from "../config";
import { type Chain, connectChain } from "../lib/chain";
import { plainError } from "../lib/errors";
import { connectCip30, connectTestWallet, type Wallet } from "../lib/wallet";

export type Route = "home" | "teams" | "payme" | "create" | "jobs" | "network" | "cheat";
export const ROUTES: Route[] = ["home", "teams", "payme", "create", "jobs", "network", "cheat"];

type ChainState = { status: "loading" } | { status: "ready"; chain: Chain } | { status: "failed"; message: string };

type AppState = {
  chainState: ChainState;
  chain: Chain | null;
  retryChain(): void;
  wallet: Wallet | null;
  connect(id: string): Promise<void>;
  disconnect(): void;
  walletError: string | null;
  connecting: boolean;
  /** Wall clock, ms, ticking every second. */
  now: number;
  /** Chain time minus wall clock, ms (a devnet's clock may differ). */
  skew: number;
  route: Route;
  go(route: Route): void;
  /** Bumped after a transaction, so lists read the chain again. */
  version: number;
  bump(): void;
};

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const s = useContext(Ctx);
  if (!s) throw new Error("useApp outside AppProvider");
  return s;
}

const WALLET_KEY = "heartbeat.wallet";

function routeFromHash(): Route {
  const h = window.location.hash.replace(/^#\/?/, "") as Route;
  return ROUTES.includes(h) ? h : "home";
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [chainState, setChainState] = useState<ChainState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [skew, setSkew] = useState(0);
  const [route, setRoute] = useState<Route>(routeFromHash());
  const [version, setVersion] = useState(0);

  const config = useMemo(() => appConfig(), []);
  const providerLabel =
    config.provider.kind === "yaci" ? "The devnet" : config.provider.kind === "koios" ? "Koios" : config.provider.kind === "demeter" ? "Demeter" : "Blockfrost";

  useEffect(() => {
    let live = true;
    setChainState({ status: "loading" });
    connectChain(config)
      .then((chain) => live && setChainState({ status: "ready", chain }))
      .catch((err) => live && setChainState({ status: "failed", message: plainError(err, providerLabel) }));
    return () => {
      live = false;
    };
  }, [config, attempt, providerLabel]);

  const chain = chainState.status === "ready" ? chainState.chain : null;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Keep the chain's clock in view: countdowns use chain time.
  useEffect(() => {
    if (!chain) return;
    let live = true;
    const read = () =>
      chain
        .chainTime()
        .then((t) => {
          // Blocks come every few seconds: only a large gap is a real skew.
          const gap = t - Date.now();
          if (live) setSkew(Math.abs(gap) > 30_000 ? gap : 0);
        })
        .catch(() => undefined);
    read();
    const t = setInterval(read, 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [chain]);

  useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const go = useCallback((r: Route) => {
    window.location.hash = r === "home" ? "/" : `/${r}`;
    window.scrollTo({ top: 0 });
  }, []);

  const connect = useCallback(
    async (id: string) => {
      if (!chain) return;
      setConnecting(true);
      setWalletError(null);
      try {
        const w = id === "test" ? await connectTestWallet(chain) : await connectCip30(id, chain);
        setWallet(w);
        localStorage.setItem(WALLET_KEY, id);
      } catch (err) {
        setWalletError(plainError(err, chain.providerName));
      } finally {
        setConnecting(false);
      }
    },
    [chain],
  );

  const disconnect = useCallback(() => {
    setWallet(null);
    localStorage.removeItem(WALLET_KEY);
  }, []);

  // Reconnect the last wallet: the test wallet, or a CIP-30 wallet that
  // already allowed this site.
  useEffect(() => {
    if (!chain || wallet) return;
    const id = localStorage.getItem(WALLET_KEY);
    if (!id) return;
    if (id === "test") {
      if (chain.name === "devnet") void connect("test");
      return;
    }
    const entry = (globalThis as { cardano?: Record<string, { isEnabled?: () => Promise<boolean> }> }).cardano?.[id];
    entry
      ?.isEnabled?.()
      .then((on) => {
        if (on) void connect(id);
      })
      .catch(() => undefined);
    // Only on first load of the chain.
  }, [chain]);

  const value: AppState = {
    chainState,
    chain,
    retryChain: () => setAttempt((a) => a + 1),
    wallet,
    connect,
    disconnect,
    walletError,
    connecting,
    now: now + skew,
    skew,
    route,
    go,
    version,
    bump: () => setVersion((v) => v + 1),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
