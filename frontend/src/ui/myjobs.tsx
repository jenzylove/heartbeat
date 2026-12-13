// My jobs: every job this wallet owns, what is due, what is left, and the
// owner's two actions, top up and cancel.

import { useCallback, useEffect, useState } from "react";

import { cancel, canTopUp, type Stage, topUp } from "../lib/actions";
import { plainError } from "../lib/errors";
import { ada, clock, countdown, parseAda, short } from "../lib/format";
import { describeJobs, type JobView, KIND_LABEL, ownedBy, readJobs } from "../lib/jobs";
import { askWallet, Needs, Notice, Pulse, SectionTitle, StageLine, TxLink } from "./common";
import { JobMonitor } from "./monitor";
import { useApp } from "./state";

export function MyJobsScreen() {
  const app = useApp();
  return (
    <div className="screen">
      <SectionTitle index="03" sub="Jobs this wallet owns. Bots run them; you can top one up or cancel it and take the budget back.">
        My jobs
      </SectionTitle>
      <Needs>{app.wallet ? <MyJobs /> : <MineOrAsk />}</Needs>
    </div>
  );
}

/** Before a wallet: what this screen does, and a live job to look at. */
function MineOrAsk() {
  const app = useApp();
  return (
    <div className="ask">
      <div className="ask__copy">
        <p className="ask__lead">Every job you own, in one place.</p>
        <ul className="ask__list">
          <li>
            <strong>See what is due</strong> and how much budget is left, read live from the chain.
          </li>
          <li>
            <strong>Top up</strong> a job that is running low, without stopping it.
          </li>
          <li>
            <strong>Cancel</strong> any time; the unused budget comes straight back to you.
          </li>
        </ul>
        <div className="row row--wrap">
          <button className="btn" onClick={askWallet}>
            Show my jobs
          </button>
          <button className="btn btn--ghost" onClick={() => app.go("create")}>
            Create a job first
          </button>
        </div>
        <p className="muted small">Your jobs are found by your wallet's key, so a wallet is needed to list them. Nothing is signed to look.</p>
      </div>
      <div className="ask__art">
        <JobMonitor compact />
        <p className="muted small ask__cap">This is what a running job looks like. This one is ours; yours show up here the same way.</p>
      </div>
    </div>
  );
}

function MyJobs() {
  const app = useApp();
  const chain = app.chain!;
  const wallet = app.wallet!;
  const [views, setViews] = useState<JobView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const jobs = await readJobs(chain);
      const all = await describeJobs(chain, jobs, Date.now() + app.skew);
      setViews(ownedBy(all, wallet.keyHash).sort((a, b) => a.due - b.due));
      setError(null);
    } catch (err) {
      setError(plainError(err, chain.providerName));
    }
    // app.skew changes rarely; the list refreshes on its own every 15 s.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, wallet]);

  useEffect(() => {
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load, app.version]);

  if (error && !views) return <Notice tone="bad">{error}</Notice>;
  if (!views) return <p className="muted">Reading your jobs…</p>;
  if (views.length === 0) {
    return (
      <div className="empty stack">
        <p>This wallet owns no open jobs.</p>
        <div className="row">
          <button className="btn" onClick={() => app.go("create")}>
            Create a job
          </button>
          <button className="btn btn--ghost" onClick={() => app.go("payme")}>
            Pay me every 2 minutes
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="stack">
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <ul className="jobs">
        {views.map((v) => (
          <JobRow key={v.name} view={v} onChanged={() => { app.bump(); void load(); }} />
        ))}
      </ul>
    </div>
  );
}

function JobRow({ view, onChanged }: { view: JobView; onChanged(): void }) {
  const app = useApp();
  const chain = app.chain!;
  const wallet = app.wallet!;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("5");
  const [stage, setStage] = useState<Stage | null>(null);
  const [doing, setDoing] = useState<"topup" | "cancel" | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<{ label: string; hash: string } | null>(null);

  const due = view.verdict.state === "due" || (view.verdict.state === "waiting" && app.now >= view.due);
  const add = parseAda(amount);

  const run = async (what: "topup" | "cancel") => {
    setError(null);
    setDoing(what);
    try {
      if (what === "topup") {
        if (add === null || add <= 0n) throw new Error("amount");
        const hash = await topUp({ chain, wallet }, view.job, add, setStage);
        setLastTx({ label: `Added ${ada(add)}`, hash });
      } else {
        const hash = await cancel({ chain, wallet }, view.job, setStage);
        setLastTx({ label: `Cancelled, ${ada(view.budget)} back to you`, hash });
      }
      setConfirmCancel(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error && err.message === "amount" ? "Enter an amount in ADA." : plainError(err, chain.providerName));
    } finally {
      setDoing(null);
      setStage(null);
    }
  };

  const state =
    view.verdict.state === "refused" ? "refused" : due ? "due" : "waiting";

  return (
    <li className={`job job--${state}`}>
      <button className="job__head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="job__kind">{KIND_LABEL[view.kind]}</span>
        <span className="job__when">
          {state === "refused" ? "Stuck" : due ? "Due now" : `Due ${countdown(view.due, app.now)}`}
        </span>
        {state === "due" ? <Pulse className="job__pulse" /> : null}
        <span className="job__name mono">{short(view.name, 6, 4)}</span>
      </button>
      <dl className="facts facts--tight">
        <div>
          <dt>Budget left</dt>
          <dd>{ada(view.budget)}</dd>
        </div>
        <div>
          <dt>Fee per run</dt>
          <dd>{ada(view.fee)}</dd>
        </div>
        <div>
          <dt>Runs so far</dt>
          <dd>{view.runs ?? "…"}</dd>
        </div>
        <div>
          <dt>Runs left</dt>
          <dd>{view.closesNext ? "last one next" : Number.isFinite(view.runsLeft) ? view.runsLeft : "many"}</dd>
        </div>
      </dl>
      {view.verdict.state === "refused" ? <Notice>{`Bots will not run it: ${view.verdict.reason}`}</Notice> : null}
      {view.verdict.state === "waiting" && !due ? <p className="muted small">{view.verdict.reason}</p> : null}
      {open ? (
        <div className="job__more stack">
          <p className="small">
            Due at <strong>{clock(view.due)}</strong>
            {view.interval ? `, then every ${Math.round(view.interval / 60_000)} min` : ", once"}.
            {view.turns ? " Turns mode: bonded operators take turns." : " Any bot may run it."}
          </p>
          <p className="small">
            {view.kind === "vesting" ? "Releases go to " : "Unused budget goes to "}
            <span className="mono break">{view.refund}</span>
          </p>
          <div className="row row--wrap">
            {canTopUp(view.job) ? (
              <div className="inline-form">
                <label className="sr" htmlFor={`add-${view.name}`}>
                  ADA to add
                </label>
                <input id={`add-${view.name}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <button className="btn btn--ghost" onClick={() => run("topup")} disabled={!!doing}>
                  {doing === "topup" ? "Adding…" : "Top up"}
                </button>
              </div>
            ) : (
              <p className="muted small">A vesting job can not be topped up: it would lose track of its vesting position.</p>
            )}
            {confirmCancel ? (
              <div className="confirm">
                <span className="small">
                  Cancel and take back {ada(view.budget)}?{view.kind === "vesting" ? " The vesting position stays on chain." : ""}
                </span>
                <button className="btn btn--bad" onClick={() => run("cancel")} disabled={!!doing}>
                  {doing === "cancel" ? "Cancelling…" : "Yes, cancel"}
                </button>
                <button className="btn btn--ghost" onClick={() => setConfirmCancel(false)} disabled={!!doing}>
                  Keep it
                </button>
              </div>
            ) : (
              <button className="btn btn--ghost" onClick={() => setConfirmCancel(true)}>
                Cancel the job
              </button>
            )}
          </div>
          <StageLine stage={stage} />
          {error ? <Notice tone="bad">{error}</Notice> : null}
        </div>
      ) : null}
      {lastTx ? (
        <p className="small">
          {lastTx.label}: <TxLink hash={lastTx.hash} />
        </p>
      ) : null}
    </li>
  );
}
