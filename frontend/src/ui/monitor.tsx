// The live job monitor: one real job on preprod, read from the chain, drawn
// as the four parties it touches. Budget pays the bot, the bot moves the
// contract, the contract pays the wallet. Every run lights the path and links
// its transaction.

import "./monitor.css";

import { useEffect, useRef, useState } from "react";

import { readHistory, type RunRecord } from "../lib/history";
import { ada, clock, lateness, short } from "../lib/format";
import { describeJobs, findJob, type JobView, vestingTarget } from "../lib/jobs";
import { useApp } from "./state";

/** The always open demo job: pays a test wallet 1.5 ADA every 10 minutes until Dec 21 2026. */
/** The hosted operator, a public address: the cheat test builds from it when no wallet is connected. */
export const HOSTED_BOT =
  "addr_test1qqjzy0fgmmd293gzdhsd66awqhtkle9skdzs4hd8ymad03qqhn4nxma5uu6gpyl4mmmp4phpezendaz88ah264vx7aks28hf3q";

export const DEMO_JOB = "3343fb4fcf112b0bd9a5a24e80e4b3e20ffb0c0c58efc6e892377c2ffef71930";

type Live = {
  view: JobView;
  vesting: bigint | null;
  runs: RunRecord[];
  runsRead: boolean;
  readAt: number;
};

function useLiveJob(name: string) {
  const app = useApp();
  const chain = app.chain;
  const [live, setLive] = useState<Live | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!chain?.hb) return;
    let on = true;
    const read = async () => {
      try {
        const job = await findJob(chain, name);
        if (!job) {
          if (on) setGone(true);
          return;
        }
        const [[view], target] = await Promise.all([describeJobs(chain, [job], Date.now() + app.skew), vestingTarget(chain, job)]);
        const vesting = target ? BigInt(target.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0") : null;
        if (!on) return;
        setLive((prev) => ({ view, vesting, runs: prev?.runs ?? [], runsRead: prev?.runsRead ?? false, readAt: Date.now() }));
        // The run log is slower to read: it fills in after.
        if (chain.history) {
          const hist = await readHistory(chain, 12).catch(() => null);
          if (on && hist) setLive((prev) => (prev ? { ...prev, runs: hist.runs.filter((r) => r.job === name).slice(0, 5), runsRead: true } : prev));
        }
      } catch {
        // Read again on the next tick; the last good reading stays on screen.
      }
    };
    void read();
    const t = setInterval(read, 15_000);
    return () => {
      on = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, name]);
  return { live, gone };
}

const NODES = [
  { k: "budget", t: "Job budget", s: "locked once by the owner" },
  { k: "bot", t: "Any bot", s: "runs it when due" },
  { k: "contract", t: "Vesting contract", s: "IOG contracts library" },
  { k: "wallet", t: "Recipient", s: "never signs again" },
] as const;

function mmss(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function JobMonitor({ compact = false }: { compact?: boolean }) {
  const app = useApp();
  const { live, gone } = useLiveJob(DEMO_JOB);
  const [flash, setFlash] = useState(0);
  const last = useRef<string | null>(null);

  // A new run on chain: send the pulse along the path.
  const latest = live?.runs[0]?.txHash ?? null;
  useEffect(() => {
    if (!latest) return;
    if (last.current && last.current !== latest) setFlash((n) => n + 1);
    last.current = latest;
  }, [latest]);

  const view = live?.view;
  const due = view?.due ?? 0;
  const left = due - app.now;
  const interval = view?.interval ?? 600_000;
  const progress = view ? Math.min(1, Math.max(0, 1 - left / interval)) : 0;
  const isDue = !!view && left <= 0;
  const explorer = (h: string) => app.chain?.explorer(h) ?? null;

  return (
    <div className={`mon dark ${compact ? "mon--compact" : ""}`} aria-label="A live job on Cardano preprod">
      <div className="mon__top">
        <span className="mon__live">
          <i /> Live job on preprod
        </span>
        <span className="mon__id mono">job {short(DEMO_JOB, 6, 4)}</span>
      </div>

      <div className="mon__clock">
        <svg viewBox="0 0 120 120" className="mon__ring" aria-hidden="true">
          <circle cx="60" cy="60" r="52" className="mon__ring-bg" />
          <circle cx="60" cy="60" r="52" className="mon__ring-fg" pathLength={1} style={{ strokeDashoffset: 1 - progress }} />
        </svg>
        <div className="mon__count">
          <span className="mon__label">{isDue ? "Due now" : "Next payment in"}</span>
          <strong className="mono">{view ? (isDue ? "running" : mmss(left)) : "··:··"}</strong>
          <span className="mon__sub">{view ? `About ${ada(1_500_000n)} to the recipient, ${ada(view.fee)} to the bot` : gone ? "This demo job has finished." : "Reading the chain…"}</span>
        </div>
      </div>

      <ol className={`mon__path ${isDue ? "is-due" : ""}`} key={flash} data-flash={flash > 0 ? "on" : "off"}>
        {NODES.map((n, i) => (
          <li key={n.k} className={`mon__node mon__node--${n.k}`} style={{ ["--i" as string]: i }}>
            <span className="mon__dot" />
            <span className="mon__nt">{n.t}</span>
            <span className="mon__ns">{n.s}</span>
            <span className="mon__nv mono">
              {n.k === "budget" && view ? ada(view.lovelace) : null}
              {n.k === "bot" && view ? `${ada(view.fee)} a run` : null}
              {n.k === "contract" && live?.vesting != null ? `${ada(live.vesting)} left` : null}
              {n.k === "wallet" && view ? "paid on chain" : null}
            </span>
          </li>
        ))}
      </ol>

      {!compact ? (
        <div className="mon__log">
          <p className="mon__label">Last runs, read from the chain</p>
          {live && live.runs.length > 0 ? (
            <ul>
              {live.runs.map((r) => {
                const url = explorer(r.txHash);
                return (
                  <li key={r.txHash}>
                    <span className="mono">{clock(r.time, false)}</span>
                    <span>paid {ada(r.fee)} fee</span>
                    <span className="mon__late">{r.late > 0 ? lateness(r.late) : "on time"}</span>
                    {url ? (
                      <a className="mono" href={url} target="_blank" rel="noreferrer">
                        {r.txHash.slice(0, 8)}… ↗
                      </a>
                    ) : (
                      <span className="mono">{r.txHash.slice(0, 8)}…</span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mon__empty">{live?.runsRead ? "No run of this job in the latest blocks yet. The next one lands after the countdown." : "Reading the last runs from the chain…"}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
