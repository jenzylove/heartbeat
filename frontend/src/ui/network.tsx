// The public network page: open jobs and whether bots will run them, recent
// runs with their lateness and cost, grouped runs, operators on the roster,
// their bonds, and slashes. Every number is read from the chain.

import { useCallback, useEffect, useState } from "react";
import { bondAddress, bondConfigOf, decodeRoster, onTurn, readBonds, type Roster } from "heartbeat-off-chain";
import { serializeAddressObj, scriptAddress as jsonScriptAddress } from "@meshsdk/core";

import { plainError } from "../lib/errors";
import { ada, clock, countdown, lateness, short, when } from "../lib/format";
import { type History, readHistory, type RunRecord } from "../lib/history";
import { describeJobs, type JobView, KIND_LABEL, readJobs } from "../lib/jobs";
import { Needs, Notice, Pulse, SectionTitle, TxLink } from "./common";
import { JobMonitor } from "./monitor";
import { useApp } from "./state";

export function NetworkScreen() {
  return (
    <div className="screen screen--wide">
      <SectionTitle index="04" sub="Every open job, every recent run and how late it was, and the operators who stand behind them with a bond.">
        The network
      </SectionTitle>
      <Needs>
        <div className="net__live">
          <JobMonitor />
        </div>
        <Network />
      </Needs>
    </div>
  );
}

type Operators = { roster: Roster; bonds: Map<string, { lovelace: bigint; exiting: boolean }> };

function Network() {
  const app = useApp();
  const chain = app.chain!;
  const [jobs, setJobs] = useState<JobView[] | null>(null);
  const [history, setHistory] = useState<History | null>(null);
  const [ops, setOps] = useState<Operators | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);

  const load = useCallback(async () => {
    const d = chain.deployment!;
    const hb = chain.hb!;
    try {
      const [views, hist, rosterUtxos, bondUtxos] = await Promise.all([
        readJobs(chain).then((j) => describeJobs(chain, j, Date.now() + app.skew)),
        readHistory(chain, 20).catch(() => null),
        chain.provider.fetchAddressUTxOs(serializeAddressObj(jsonScriptAddress(d.roster.policy), chain.networkId)),
        chain.provider.fetchAddressUTxOs(bondAddress(hb, bondConfigOf(d))),
      ]);
      const holder = rosterUtxos.find((u) => u.output.amount.some((a) => a.unit === d.roster.policy + d.roster.name));
      if (holder?.output.plutusData) {
        const roster = decodeRoster(holder.output.plutusData);
        const bonds = new Map<string, { lovelace: bigint; exiting: boolean }>();
        for (const b of readBonds(hb, bondConfigOf(d), bondUtxos)) {
          const l = BigInt(b.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
          const cur = bonds.get(b.datum.operator);
          bonds.set(b.datum.operator, { lovelace: (cur?.lovelace ?? 0n) + l, exiting: (cur?.exiting ?? false) || b.datum.exitAt !== null });
        }
        setOps({ roster, bonds });
      }
      setJobs(views.sort((a, b) => a.due - b.due));
      setHistory(hist);
      setError(null);
      setReadAt(Date.now());
    } catch (err) {
      setError(plainError(err, chain.providerName));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain]);

  useEffect(() => {
    void load();
    const t = setInterval(load, 20_000);
    return () => clearInterval(t);
  }, [load, app.version]);

  if (error && !jobs) {
    return (
      <div className="stack">
        <Notice tone="bad">{error}</Notice>
        <button className="btn btn--ghost" onClick={() => void load()}>
          Try again
        </button>
      </div>
    );
  }
  if (!jobs) return <p className="muted">Reading the chain…</p>;

  const due = jobs.filter((j) => j.verdict.state === "due" || (j.verdict.state === "waiting" && app.now >= j.due)).length;
  const refused = jobs.filter((j) => j.verdict.state === "refused");
  const runs = history?.runs ?? [];
  const late = runs.filter((r) => r.late > 0);
  // A bond that is leaving no longer backs anything.
  const bonded = ops ? [...ops.bonds.values()].filter((b) => !b.exiting).reduce((s, b) => s + b.lovelace, 0n) : null;

  return (
    <div className="network">
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <div className="stats">
        <Stat label="Open jobs" value={String(jobs.length)} />
        <Stat label="Due now" value={String(due)} live={due > 0} />
        <Stat label="Recent runs" value={history ? String(runs.length) : "…"} />
        <Stat label="Average lateness" value={runs.length ? lateness(runs.reduce((s, r) => s + r.late, 0) / runs.length) : "…"} />
        <Stat label="Operators" value={ops ? String(ops.roster.operators.length) : "…"} />
        <Stat label="Bonded" value={bonded === null ? "…" : ada(bonded)} />
      </div>
      {readAt ? <p className="muted small">Read from the chain at {clock(readAt)}. Refreshes every 20 seconds.</p> : null}

      <section className="block">
        <h2>Open jobs</h2>
        {jobs.length === 0 ? (
          <p className="muted">No open jobs right now.</p>
        ) : (
          <ul className="list">
            {jobs.map((j) => (
              <JobLine key={j.name} j={j} />
            ))}
          </ul>
        )}
      </section>

      <section className="block">
        <h2>Recent runs</h2>
        {!chain.history ? (
          <p className="muted">Run history needs a Blockfrost or Demeter key. Koios shows open jobs only.</p>
        ) : !history ? (
          <p className="muted">The provider did not give the history this time. It is read again shortly.</p>
        ) : runs.length === 0 ? (
          <p className="muted">No runs yet.</p>
        ) : (
          <>
            <Groups runs={runs} />
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Job</th>
                    <th scope="col">Late</th>
                    <th scope="col">Bot fee</th>
                    <th scope="col">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.txHash + r.job}>
                      <td>{when(r.time)}</td>
                      <td>
                        <span className="mono">{short(r.job, 6, 4)}</span>
                        <span className="muted small"> {r.kind === "vesting" ? "vesting" : "library"}</span>
                      </td>
                      <td className={r.late > 0 ? "warn" : "good"}>{lateness(r.late)}</td>
                      <td>{ada(r.fee)}</td>
                      <td>
                        <TxLink hash={r.txHash} />
                        {r.group > 1 ? <span className="tag">group of {r.group}</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {late.length ? (
              <p className="muted small">
                Lateness is the block time minus the time the job was due. Blocks come every few seconds, so a few seconds late is on
                time in practice.
              </p>
            ) : null}
          </>
        )}
      </section>

      <section className="block">
        <h2>Refusals</h2>
        <p className="muted">
          Jobs no bot will run, and why. A cheating transaction never reaches the chain: the scripts refuse it while it is built. Try one
          on the cheat test page.
        </p>
        {refused.length === 0 ? (
          <p className="muted">No open job is refused right now.</p>
        ) : (
          <ul className="list">
            {refused.map((j) => (
              <li key={j.name} className="line line--refused">
                <span className="mono">{short(j.name, 6, 4)}</span>
                <span>{KIND_LABEL[j.kind]}</span>
                <span className="muted">{j.verdict.state === "refused" ? j.verdict.reason : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="block">
        <h2>Operators and bonds</h2>
        {!ops ? (
          <p className="muted">The roster can not be read right now.</p>
        ) : (
          <>
            <p className="muted">
              Operators take turns of {Math.round(Number(ops.roster.turnLength) / 1000)} s. A late one loses up to{" "}
              {ada(ops.roster.penalty)} of its bond, and {String(ops.roster.ownerShare)}% of that goes to the job's owner.
            </p>
            <ul className="list">
              {ops.roster.operators.map((o) => {
                const b = ops.bonds.get(o);
                const isOn = onTurn(ops.roster, BigInt(Math.round(app.now))) === o;
                return (
                  <li key={o} className={`line ${isOn ? "line--on" : ""}`}>
                    <span className="mono">{short(o, 8, 4)}</span>
                    <span>{b ? `${ada(b.lovelace)} bonded${b.exiting ? ", leaving" : ""}` : "no bond"}</span>
                    {isOn ? (
                      <span className="on-turn">
                        <Pulse /> on turn
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <h3>Slashes</h3>
        {!chain.history ? (
          <p className="muted">Slash history needs a Blockfrost or Demeter key.</p>
        ) : !history || history.slashes.length === 0 ? (
          <p className="muted">No bond has been slashed recently.</p>
        ) : (
          <ul className="list">
            {history.slashes.map((s) => (
              <li key={s.txHash + s.operator} className="line line--slash">
                <span>{when(s.time)}</span>
                <span className="mono">{short(s.operator, 8, 4)}</span>
                <span>
                  lost {ada(s.penalty)}, {ada(s.toOwner)} to the owner
                </span>
                <TxLink hash={s.txHash} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value, live = false }: { label: string; value: string; live?: boolean }) {
  return (
    <div className={`stat ${live ? "stat--live" : ""}`}>
      <span className="stat__value">{value}</span>
      <span className="stat__label">{label}</span>
    </div>
  );
}

function JobLine({ j }: { j: JobView }) {
  const { now } = useApp();
  const due = j.verdict.state === "due" || (j.verdict.state === "waiting" && now >= j.due);
  const state = j.verdict.state === "refused" ? "refused" : due ? "due" : "waiting";
  return (
    <li className={`line line--${state}`}>
      <span className="mono">{short(j.name, 6, 4)}</span>
      <span>{KIND_LABEL[j.kind]}</span>
      <span>
        {state === "refused" ? "refused" : due ? "due now" : `due ${countdown(j.due, now)}`}
        {j.turns ? <span className="tag">turns</span> : null}
      </span>
      <span className="muted">
        {ada(j.fee)} a run, {ada(j.budget)} left
      </span>
      {state === "due" ? <Pulse className="line__pulse" /> : null}
    </li>
  );
}

/** Grouped runs and what each job in them cost (acceptance test A5). */
function Groups({ runs }: { runs: RunRecord[] }) {
  const seen = new Map<string, RunRecord>();
  for (const r of runs) if (r.group > 1 && !seen.has(r.txHash)) seen.set(r.txHash, r);
  const singles = runs.filter((r) => r.group === 1 && r.txFee !== null);
  const single = singles.length ? singles.reduce((s, r) => s + r.txFee!, 0n) / BigInt(singles.length) : null;
  if (seen.size === 0) return null;
  return (
    <ul className="groups">
      {[...seen.values()].map((g) => (
        <li key={g.txHash}>
          <strong>{g.group} jobs in one transaction</strong>
          {g.txFee !== null ? (
            <span>
              {" "}
              network fee {ada(g.txFee)}, so {ada(g.txFee / BigInt(g.group))} a job
              {single !== null ? ` against ${ada(single)} for a run alone` : ""}.
            </span>
          ) : null}{" "}
          <TxLink hash={g.txHash} />
        </li>
      ))}
    </ul>
  );
}
