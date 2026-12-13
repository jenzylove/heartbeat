// Cheat test: try to break a live vesting job from this wallet. Each cheat is
// built against the live chain, which runs every script, and is never sent.
// The page shows the plain reason the scripts refused it.

import { useCallback, useEffect, useState } from "react";

import { type CheatResult, cheatKeepMoney, cheatRunEarly } from "../lib/actions";
import { plainError } from "../lib/errors";
import { ada, countdown, short } from "../lib/format";
import { describeJobs, type JobView, readJobs } from "../lib/jobs";
import { type Wallet, watchOnly } from "../lib/wallet";
import { Needs, Notice, SectionTitle } from "./common";
import { DEMO_JOB, HOSTED_BOT } from "./monitor";
import { useApp } from "./state";

type Cheat = "keep" | "early";

const CHEATS: { id: Cheat; title: string; what: string }[] = [
  {
    id: "keep",
    title: "Keep the money",
    what: "Run the job like a bot, but send the released money to your own address instead of the recipient's.",
  },
  {
    id: "early",
    title: "Run it early",
    what: "Run the job before it is due, to take the bot fee and the release ahead of time.",
  },
];

export function CheatScreen() {
  return (
    <div className="screen">
      <SectionTitle index="05" sub="Try to cheat a live job. No wallet needed: the cheating transaction is built against the real chain, every script runs, and you see why they say no. Nothing is signed or sent.">
        Cheat test
      </SectionTitle>
      <Needs>
        <Cheats />
      </Needs>
    </div>
  );
}

function Cheats() {
  const app = useApp();
  const chain = app.chain!;
  const [watch, setWatch] = useState<Wallet | null>(null);
  useEffect(() => {
    if (app.wallet) return;
    let on = true;
    void watchOnly(chain, HOSTED_BOT, "a public practice address")
      .then((w) => on && setWatch(w))
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [chain, app.wallet]);
  const wallet = app.wallet ?? watch;
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState<Cheat | null>(null);
  const [results, setResults] = useState<Partial<Record<Cheat, CheatResult | { error: string }>>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!wallet) return;
    try {
      const all = await describeJobs(chain, await readJobs(chain), Date.now() + app.skew);
      const vesting = all
        .filter((v) => v.kind === "vesting" && v.verdict.state !== "refused")
        .sort((a, b) => Number(b.name === DEMO_JOB) - Number(a.name === DEMO_JOB) || Number(b.ownerKey === wallet.keyHash) - Number(a.ownerKey === wallet.keyHash) || a.due - b.due);
      setJobs(vesting);
      setPick((p) => (vesting.some((v) => v.name === p) ? p : vesting[0]?.name ?? ""));
      setError(null);
    } catch (err) {
      setError(plainError(err, chain.providerName));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, wallet]);

  useEffect(() => {
    void load();
  }, [load, app.version]);

  const job = jobs?.find((j) => j.name === pick) ?? null;

  const tryIt = async (id: Cheat) => {
    if (!job || !wallet) return;
    setBusy(id);
    setResults((r) => ({ ...r, [id]: undefined }));
    try {
      const res = id === "keep" ? await cheatKeepMoney({ chain, wallet }, job.name) : await cheatRunEarly({ chain, wallet }, job.name);
      setResults((r) => ({ ...r, [id]: res }));
    } catch (err) {
      setResults((r) => ({ ...r, [id]: { error: plainError(err, chain.providerName) } }));
    } finally {
      setBusy(null);
    }
  };

  if (error && !jobs) return <Notice tone="bad">{error}</Notice>;
  if (!jobs) return <p className="muted">Looking for vesting jobs…</p>;
  if (jobs.length === 0) {
    return (
      <div className="empty stack">
        <p>The cheat test needs a vesting job that is still running, and none is open right now.</p>
        <p className="muted">Start the 2 minute demo, then come back here while its releases are pending. Nothing you try here is sent.</p>
        <button className="btn" onClick={() => app.go("payme")}>
          Start one: pay me every 2 minutes
        </button>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="field">
        <label htmlFor="cheat-job">Job to attack</label>
        <select id="cheat-job" value={pick} onChange={(e) => { setPick(e.target.value); setResults({}); }}>
          {jobs.map((j) => (
            <option key={j.name} value={j.name}>
              {short(j.name, 6, 4)} · {j.name === DEMO_JOB ? "the live demo job" : app.wallet && j.ownerKey === app.wallet.keyHash ? "yours" : "someone else's"} · due{" "}
              {app.now >= j.due ? "now" : countdown(j.due, app.now)}
            </option>
          ))}
        </select>
        {job ? (
          <span className="field__hint">
            Releases go to <span className="mono">{short(job.refund, 12, 6)}</span>. The bot fee is {ada(job.fee)}.
          </span>
        ) : null}
      </div>
      <ol className="cheats">
        {CHEATS.map((c, i) => {
          const r = results[c.id];
          return (
            <li key={c.id} className="cheat">
              <span className="cheat__n">{i + 1}</span>
              <div className="stack">
                <h2>{c.title}</h2>
                <p className="muted">{c.what}</p>
                <button className="btn btn--bad" onClick={() => tryIt(c.id)} disabled={!!busy || !job}>
                  {busy === c.id ? "The chain is checking…" : "Try it"}
                </button>
                {r && "error" in r ? <Notice>{r.error}</Notice> : null}
                {r && "refused" in r ? (
                  <div className={`verdict ${r.refused ? "verdict--refused" : "verdict--passed"}`} role="status">
                    <strong>{r.refused ? "Refused" : "Not refused"}</strong>
                    <span>{r.sentence.replace(/^Refused: /, "")}</span>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      <p className="muted small">
        Nothing on this page is ever signed or sent, so it costs nothing. The same checks run on every node when a real transaction
        arrives.
      </p>
    </div>
  );
}
