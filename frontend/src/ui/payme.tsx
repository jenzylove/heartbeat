// "Pay me every 2 minutes": one signature funds a vesting job that pays the
// same wallet 3 times; the screen then watches each release arrive.

import { useCallback, useEffect, useRef, useState } from "react";
import type { UTxO } from "@meshsdk/core";

import { type Created, createPayMe, PAY_ME, type Stage } from "../lib/actions";
import { plainError } from "../lib/errors";
import { ada, clock, countdown } from "../lib/format";
import { findJob } from "../lib/jobs";
import { askWallet, Needs, Notice, Pulse, SectionTitle, SignNote, StageLine, TxLink } from "./common";
import { JobMonitor } from "./monitor";
import { useApp } from "./state";

type Release = { txHash: string; lovelace: string; seenAt: number };
type Saved = Created & { before: string[]; arrived: Release[]; refund?: Release; closed?: boolean };

const keyFor = (network: string, address: string) => `heartbeat.payme.${network}.${address}`;

function load(key: string): Saved | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

const refOf = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;
const lovelaceOf = (u: UTxO) => u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";

export function PayMeScreen() {
  const app = useApp();
  return (
    <div className="screen">
      <SectionTitle index="01" sub="Sign once. 9 ADA vest to you over 6 minutes, and a bot claims what has vested every 2 minutes. It earns its fee only by doing it.">
        Pay me every 2 minutes
      </SectionTitle>
      <Needs>{app.wallet ? <PayMe /> : <PayMePreview />}</Needs>
    </div>
  );
}

/** The three releases, drawn before anything is signed. */
function Plan() {
  const steps = [
    { t: "0:00", h: "You sign once", d: "9 ADA and a small bot budget go into a vesting contract and a job." },
    { t: "2:00", h: "Release 1", d: "A bot claims what has vested. It lands in your wallet." },
    { t: "4:00", h: "Release 2", d: "Another bot run. You do nothing." },
    { t: "6:00", h: "Release 3, done", d: "The rest arrives. Unused budget comes back to you." },
  ];
  return (
    <ol className="plan">
      {steps.map((s, i) => (
        <li key={s.h} style={{ ["--i" as string]: i }}>
          <span className="plan__t mono">{s.t}</span>
          <span className="plan__dot" />
          <div>
            <strong>{s.h}</strong>
            <p>{s.d}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Before a wallet: the plan, the price, and a live job to watch. */
function PayMePreview() {
  return (
    <div className="ask">
      <div className="ask__copy">
        <Plan />
        <dl className="facts">
          <div>
            <dt>You lock</dt>
            <dd>{ada(PAY_ME.perRelease * BigInt(PAY_ME.releases))}</dd>
          </div>
          <div>
            <dt>You get back</dt>
            <dd>all of it, in 3 releases</dd>
          </div>
          <div>
            <dt>Bot fee per run</dt>
            <dd>{ada(PAY_ME.fee)}</dd>
          </div>
        </dl>
        <button className="btn btn--big" onClick={askWallet}>
          Start: pay me every 2 minutes
        </button>
        <SignNote />
      </div>
      <div className="ask__art">
        <p className="ask__lead">No wallet? Watch one running now.</p>
        <JobMonitor />
      </div>
    </div>
  );
}

function PayMe() {
  const app = useApp();
  const chain = app.chain!;
  const wallet = app.wallet!;
  const key = keyFor(chain.name, wallet.address);
  const [saved, setSaved] = useState<Saved | null>(() => load(key));
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [jobState, setJobState] = useState<"open" | "closed" | "unknown">("unknown");
  const bump = useRef(app.bump);
  bump.current = app.bump;

  useEffect(() => setSaved(load(key)), [key]);

  const save = useCallback(
    (s: Saved | null) => {
      setSaved(s);
      if (s) localStorage.setItem(key, JSON.stringify(s));
      else localStorage.removeItem(key);
    },
    [key],
  );

  const tagged = useCallback(
    async (datum: string) => (await chain.provider.fetchAddressUTxOs(wallet.address)).filter((u) => u.output.plutusData === datum),
    [chain, wallet],
  );

  const start = async () => {
    setError(null);
    try {
      const forwarderTag = (hash: string) => "581c" + hash;
      // Releases already in the wallet from earlier jobs are not this job's.
      const created = await createPayMe({ chain, wallet }, setStage);
      const before = (await tagged(forwarderTag(created.forwarderHash))).map(refOf);
      save({ ...created, before: before.filter((r) => !r.startsWith(created.txHash)), arrived: [] });
      app.bump();
    } catch (err) {
      setError(plainError(err, chain.providerName));
    } finally {
      setStage(null);
    }
  };

  // Watch the wallet for releases while the job runs.
  useEffect(() => {
    if (!saved || saved.closed) return;
    let live = true;
    const poll = async () => {
      try {
        const [job, releases, refunds] = await Promise.all([
          findJob(chain, saved.name),
          tagged("581c" + saved.forwarderHash),
          tagged("5820" + saved.name),
        ]);
        if (!live) return;
        setJobState(job ? "open" : "closed");
        const known = new Set(saved.arrived.map((r) => r.txHash));
        const fresh = releases
          .filter((u) => !saved.before.includes(refOf(u)) && !known.has(u.input.txHash) && u.input.txHash !== saved.txHash)
          .map((u) => ({ txHash: u.input.txHash, lovelace: lovelaceOf(u), seenAt: Date.now() }));
        const refund = saved.refund ?? (refunds[0] ? { txHash: refunds[0].input.txHash, lovelace: lovelaceOf(refunds[0]), seenAt: Date.now() } : undefined);
        if (fresh.length || (refund && !saved.refund) || (!job && !saved.closed)) {
          save({
            ...saved,
            arrived: [...saved.arrived, ...fresh].slice(0, saved.releases),
            refund,
            closed: !job,
          });
          if (fresh.length) bump.current();
        }
      } catch {
        // Try again on the next tick.
      }
    };
    void poll();
    const t = setInterval(poll, 6_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [saved, chain, tagged, save]);

  if (!saved) {
    return (
      <div className="stack">
        <dl className="facts">
          <div>
            <dt>You lock</dt>
            <dd>{ada(PAY_ME.perRelease * BigInt(PAY_ME.releases))}</dd>
          </div>
          <div>
            <dt>Paid back</dt>
            <dd>{PAY_ME.releases} claims, all of it</dd>
          </div>
          <div>
            <dt>Bot budget</dt>
            <dd>{ada(PAY_ME.budget)}</dd>
          </div>
          <div>
            <dt>Fee per run</dt>
            <dd>{ada(PAY_ME.fee)}</dd>
          </div>
        </dl>
        <p className="muted">
          The budget pays a bot {ada(PAY_ME.fee)} per release; what is left comes back to you when the job closes. The first time,
          the chain also keeps a 2 ADA deposit to register your forwarder.
        </p>
        <button className="btn btn--big" onClick={start} disabled={!!stage}>
          {stage ? "Working…" : "Start: pay me every 2 minutes"}
        </button>
        <StageLine stage={stage} />
        {error ? <Notice tone="bad">{error}</Notice> : null}
      </div>
    );
  }

  const releases = saved.arrived;
  const slots = Array.from({ length: saved.releases }, (_, i) => i);
  return (
    <div className="stack">
      <p>
        Job created in <TxLink hash={saved.txHash} />. You signed once; every release below is sent by a bot.
      </p>
      <ol className="releases">
        {slots.map((i) => {
          const due = saved.startTime + (i + 1) * saved.interval;
          const r = releases[i];
          const state = r ? "arrived" : app.now >= due ? "due" : "waiting";
          return (
            <li key={i} className={`release release--${state}`}>
              <span className="release__n">{i + 1}</span>
              <div className="release__body">
                {r ? (
                  <>
                    <strong>{ada(r.lovelace)} arrived</strong>
                    <span className="muted">
                      seen {clock(r.seenAt)} · <TxLink hash={r.txHash} />
                    </span>
                  </>
                ) : state === "due" ? (
                  <>
                    <strong>Due since {clock(due)}</strong>
                    <span className="muted">Waiting for a bot to run it.</span>
                  </>
                ) : (
                  <>
                    <strong>Due {countdown(due, app.now)}</strong>
                    <span className="muted">at {clock(due)}</span>
                  </>
                )}
              </div>
              {state === "due" ? <Pulse className="release__pulse" /> : null}
            </li>
          );
        })}
      </ol>
      {releases.length > 0 ? (
        <p className="muted small">
          {ada(releases.reduce((t, r) => t + BigInt(r.lovelace), 0n))} of 9 ADA received. Each claim pays everything vested at that
          moment, so a late claim carries more and the next one less.
        </p>
      ) : null}
      {saved.refund ? (
        <p>
          The job closed and {ada(saved.refund.lovelace)} of unused budget came back in <TxLink hash={saved.refund.txHash} />.
        </p>
      ) : null}
      {saved.closed && releases.length < saved.releases && !saved.refund ? (
        <Notice>This job closed before every release arrived. It may have been cancelled.</Notice>
      ) : null}
      {jobState === "open" && releases.length === 0 && app.now > saved.startTime + saved.interval + 120_000 ? (
        <Notice>No bot has run it yet. Bots check every few seconds; on preprod the hosted bot may be busy.</Notice>
      ) : null}
      {saved.closed ? (
        <button className="btn btn--ghost" onClick={() => save(null)}>
          Start again
        </button>
      ) : (
        <p className="muted small">You can close this page. The releases arrive anyway, and this page picks them up when you come back.</p>
      )}
    </div>
  );
}
