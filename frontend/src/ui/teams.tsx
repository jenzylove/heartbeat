import "./teams.css";

import { DEFAULT_JOB_PARAMS } from "heartbeat-off-chain";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useApp } from "./state";

const REPO = "https://github.com/jenzylove/heartbeat";

/** Network fees read from the preprod showcase run, Dec 12 2026 (docs/PITCH.md). */
const NET_GROUPED = 0.26;
const NET_ALONE = 0.527;

/** Job script parameters, the same values as deployments/preprod.json. */
const CUT_BPS = Number(DEFAULT_JOB_PARAMS.cutBps);
const TREASURY_MIN_ADA = Number(DEFAULT_JOB_PARAMS.treasuryMin) / 1e6;
const RESERVE_ADA = Number(DEFAULT_JOB_PARAMS.reserve) / 1e6;

const SNIPPET = `// From this repository: off-chain/ (heartbeat-off-chain)
import { type PartEntry, TxBuilder } from "@meshsdk/core";
import { createVestingJobParts, type Deployment, heartbeatOf, TEMPLATES } from "heartbeat-off-chain";
import preprod from "./deployments/preprod.json";

const hb = heartbeatOf(preprod as Deployment);
const MONTH = 30 * 24 * 3600 * 1000;
const job = createVestingJobParts(hb, {
  seed, owner: { keyHash, address },            // your wallet
  recipient: "addr_test1...",                   // who gets paid
  vesting: [{ policyId: "", assetName: "", total: 12_000_000_000n }],
  startTime: now, endTime: now + 12 * MONTH, interval: MONTH,
  fee: 500_000n, budget: 12n * 500_000n + 2_000_000n,
  register: true, template: TEMPLATES.heartbeat.hash,
});
const tx = await new TxBuilder({ network, provider }).build(job.parts as PartEntry[], { payer: wallet });
await tx.sign();
await tx.submit(); // job.name is the job id`;

const BOT_COMMANDS = `just bot status               # your address, bond and every job's state
just bot bond lock 30         # join the roster's turns
just bot bond accept <job id> # take on a turns job
just bot                      # run due jobs until stopped`;

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** A number that eases to its new value. */
function useEased(target: number, ms = 420): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (reducedMotion() || !Number.isFinite(target)) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - start) / ms));
      const e = 1 - Math.pow(1 - k, 3);
      const v = a + (target - a) * e;
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return shown;
}

function fmt(n: number, digits = 2): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function Figure(props: { label: string; value: number; digits?: number; unit?: string; tone?: "paid" | "signal"; big?: boolean }) {
  const { label, value, digits = 2, unit, tone, big } = props;
  const v = useEased(value);
  const cls = ["teams__figure", tone ? `teams__figure--${tone}` : "", big ? "teams__figure--big" : ""].filter(Boolean).join(" ");
  return (
    <div className={cls}>
      <span className="teams__label">{label}</span>
      <span className="teams__num">
        {fmt(v, digits)}
        {unit ? <small> {unit}</small> : null}
      </span>
    </div>
  );
}

function CopyBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="teams__code">
      <div className="teams__code-bar">
        <span className="teams__label">{label}</span>
        <button type="button" className="teams__copy" onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Section({ kicker, title, children, id }: { kicker: string; title: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="teams__section" id={id}>
      <div className="teams__section-head">
        <span className="teams__label">{kicker}</span>
        <h2 className="teams__h2">{title}</h2>
      </div>
      <div className="teams__section-body">{children}</div>
    </section>
  );
}

function wholeNumber(text: string): number {
  const n = Math.floor(Number(text));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function Calculator() {
  const [recipients, setRecipients] = useState("1000");
  const [perMonth, setPerMonth] = useState("1");
  const [feeText, setFeeText] = useState("0.5");
  const [grouped, setGrouped] = useState(true);

  const r = wholeNumber(recipients);
  const m = wholeNumber(perMonth);
  const feeValid = /^\d+(\.\d{1,6})?$/.test(feeText.trim());
  const fee = feeValid ? Number(feeText) : 0;

  // Lovelace first, so the cut rounds the way the job script does.
  const feeL = Math.round(fee * 1e6);
  const cutL = Math.floor((feeL * CUT_BPS) / 10000);
  const net = grouped ? NET_GROUPED : NET_ALONE;
  const claims = r * m;
  const pays = (claims * feeL) / 1e6;
  const treasury = (claims * cutL) / 1e6;
  const operatorKeeps = (feeL - cutL) / 1e6;
  const cost = claims * net;
  const margin = claims * operatorKeeps - cost;
  const perClaim = operatorKeeps - net;
  const reserve = r * RESERVE_ADA;
  const tooLow = feeValid && operatorKeeps < net;
  const breakEven = net / (1 - CUT_BPS / 10000);

  return (
    <div className="teams__calc">
      <div className="teams__inputs">
        <label className="teams__input">
          <span className="teams__label">Recipients</span>
          <input inputMode="numeric" value={recipients} onChange={(e) => setRecipients(e.target.value.replace(/[^\d]/g, "").slice(0, 7))} />
        </label>
        <label className="teams__input">
          <span className="teams__label">Releases per recipient a month</span>
          <input inputMode="numeric" value={perMonth} onChange={(e) => setPerMonth(e.target.value.replace(/[^\d]/g, "").slice(0, 4))} />
        </label>
        <label className="teams__input">
          <span className="teams__label">Fee per claim, ADA</span>
          <input inputMode="decimal" value={feeText} onChange={(e) => setFeeText(e.target.value.replace(/[^\d.]/g, "").slice(0, 12))} />
        </label>
        <div className="teams__input teams__toggle">
          <span className="teams__label" id="teams-group">
            Claims per transaction
          </span>
          <div className="teams__seg" role="radiogroup" aria-labelledby="teams-group">
            <button type="button" role="radio" aria-checked={grouped} className={grouped ? "is-on" : ""} onClick={() => setGrouped(true)}>
              Grouped, 5 a transaction
            </button>
            <button type="button" role="radio" aria-checked={!grouped} className={!grouped ? "is-on" : ""} onClick={() => setGrouped(false)}>
              One at a time
            </button>
          </div>
        </div>
        {!feeValid ? <p className="teams__warn">Type the fee as a number, like 0.5.</p> : null}
      </div>

      <div className="teams__results" aria-live="polite">
        <div className="teams__results-grid">
          <Figure label="Your team pays a month" value={pays} unit="ADA" big />
          <Figure label="Claims a month" value={claims} digits={0} />
          <Figure label={`To the treasury, ${CUT_BPS / 100}%`} value={treasury} unit="ADA" />
          <Figure label="Operator network cost a month" value={cost} unit="ADA" />
          <Figure label="Operator margin a month" value={margin} unit="ADA" tone={margin >= 0 ? "paid" : "signal"} />
          <Figure label="Operator margin a claim" value={perClaim} digits={3} unit="ADA" tone={perClaim >= 0 ? "paid" : "signal"} />
        </div>

        {tooLow ? (
          <p className="teams__alert">
            At this fee an operator keeps {fmt(operatorKeeps, 3)} ADA a claim and pays {fmt(net, 3)} ADA to run it. Bots will not run it at
            this fee. Set it above {fmt(breakEven, 3)} ADA.
          </p>
        ) : null}

        <ul className="teams__notes">
          <li>
            Network cost: {fmt(net, 3)} ADA a claim, {grouped ? "grouped 5 to a transaction" : "one claim alone"}. Network fees measured on
            preprod, Dec 12 2026.
          </li>
          <li>
            Each job also keeps {fmt(RESERVE_ADA, 0)} ADA in reserve for the ledger minimum, returned at the end. With one job per recipient
            that is {fmt(reserve, 0)} ADA held, not spent.
          </li>
          <li>The cut waits in the job until it reaches {fmt(TREASURY_MIN_ADA, 0)} ADA, then goes to the treasury.</li>
          <li>An illustration from your inputs, not a forecast.</li>
        </ul>
      </div>
    </div>
  );
}

export function TeamsScreen() {
  const { go } = useApp();

  return (
    <div className="teams">
      <header className="teams__hero">
        <span className="teams__label">For teams</span>
        <h1 className="teams__h1">
          Your contracts, <em>on time.</em>
          <br />
          No server to keep up.
        </h1>
        <p className="teams__lede">
          For token teams paying vesting schedules, DAOs moving proposals, and protocols with timed settings. A shared network of bots runs
          each due step, and is paid only when your contract moves.
        </p>
        <div className="teams__who">
          <span>Vesting claims</span>
          <span>DAO stage changes</span>
          <span>Settings after a delay</span>
        </div>
      </header>

      <Section
        kicker="How you sign up"
        title={
          <>
            No API key. <em>No account.</em>
          </>
        }
      >
        <p className="teams__p">
          The job is the account. You lock a budget on chain and the rules live in the script: which contract, which step, how often, and
          the fee per run.
        </p>
        <p className="teams__p">
          So there is nothing to sign up for and no key to revoke. To stop, you cancel the job and the rest comes back to you.
        </p>
        <p className="teams__p">
          Every run is a public transaction. Anyone can check it on the explorer, and a bot is paid only if your contract moved in that
          same transaction.
        </p>
      </Section>

      <Section kicker="Getting started" title="Three ways in">
        <ol className="teams__ways">
          <li className="teams__way">
            <span className="teams__way-n">01</span>
            <div className="teams__way-body">
              <h3 className="teams__h3">Use the app</h3>
              <p className="teams__p">No code. Fill in a schedule, set the fee, sign once.</p>
              <div className="teams__actions">
                <button type="button" className="teams__btn teams__btn--solid" onClick={() => go("create")}>
                  Create a job
                </button>
                <button type="button" className="teams__btn" onClick={() => go("payme")}>
                  Try it on yourself
                </button>
              </div>
            </div>
          </li>
          <li className="teams__way">
            <span className="teams__way-n">02</span>
            <div className="teams__way-body">
              <h3 className="teams__h3">From your own code</h3>
              <p className="teams__p">
                Use the TypeScript library this repository ships in <code>off-chain/</code>. It is not on npm, so use it from this
                repository. This makes a monthly vesting job for one recipient.
              </p>
              <CopyBlock code={SNIPPET} label="TypeScript" />
            </div>
          </li>
          <li className="teams__way">
            <span className="teams__way-n">03</span>
            <div className="teams__way-body">
              <h3 className="teams__h3">Run a bot and earn</h3>
              <p className="teams__p">
                Any operator may run a due job and keep the fee, less the cut. In turns mode you post a bond, once the roster admin adds you,
                and accept the jobs you will run.
              </p>
              <CopyBlock code={BOT_COMMANDS} label="Shell" />
            </div>
          </li>
        </ol>
      </Section>

      <Section
        kicker="Cost"
        id="cost"
        title={
          <>
            What a schedule <em>costs.</em>
          </>
        }
      >
        <p className="teams__p">You set the fee per run. Change the inputs to see who pays and who earns each month.</p>
        <Calculator />
      </Section>

      <Section kicker="Money" title="Who earns what">
        <div className="teams__table-wrap">
          <table className="teams__table">
            <thead>
              <tr>
                <th scope="col">Who</th>
                <th scope="col">Pays</th>
                <th scope="col">Gets</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Owner</th>
                <td>A fee per run, set by the owner, only for runs that happen</td>
                <td>On time steps, no server, half of any slash</td>
              </tr>
              <tr>
                <th scope="row">Operator</th>
                <td>The network fee of each run, and a bond in turns mode</td>
                <td>The fee minus the protocol cut, and half of any slash it makes</td>
              </tr>
              <tr>
                <th scope="row">Protocol treasury</th>
                <td>Nothing</td>
                <td>{CUT_BPS / 100}% of every fee</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>

      <Section kicker="Compare" title="Your own bot, or Heartbeat">
        <div className="teams__table-wrap">
          <table className="teams__table teams__table--compare">
            <thead>
              <tr>
                <th scope="col">
                  <span className="teams__sr">Question</span>
                </th>
                <th scope="col">Your own bot</th>
                <th scope="col">Heartbeat</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">A server to keep up</th>
                <td>Yes, yours</td>
                <td>None. Operators run the bots</td>
              </tr>
              <tr>
                <th scope="row">Keys on that server</th>
                <td>Yes, a wallet that can sign</td>
                <td>None of yours. Vested money can only reach the recipient</td>
              </tr>
              <tr>
                <th scope="row">Someone on call</th>
                <td>Yes, for when it stops</td>
                <td>Any operator may run a due job. In turns mode a missed turn costs bond</td>
              </tr>
              <tr>
                <th scope="row">Proof each step ran</th>
                <td>Your own logs</td>
                <td>A public transaction for every run</td>
              </tr>
              <tr>
                <th scope="row">What you pay when nothing runs</th>
                <td>The server, all the same</td>
                <td>Nothing. The fee is paid only when your contract moves</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        kicker="Status"
        title={
          <>
            Where it stands, <em>honestly.</em>
          </>
        }
      >
        <ul className="teams__status">
          <li>
            <span className="teams__dot teams__dot--live" aria-hidden="true" />
            <div>
              <strong>Live on Cardano preprod.</strong> Jobs, bots and bonds run on the test network today.
            </div>
          </li>
          <li>
            <span className="teams__dot" aria-hidden="true" />
            <div>
              <strong>Not on mainnet yet.</strong> Before mainnet: an independent audit, a mainnet deployment of the same scripts, and more
              operators on the roster.
            </div>
          </li>
        </ul>
        <div className="teams__links">
          <a href={`${REPO}/blob/main/docs/THREAT_MODEL.md`} target="_blank" rel="noreferrer">
            Threat model
          </a>
          <a href={`${REPO}/blob/main/docs/REVIEW.md`} target="_blank" rel="noreferrer">
            Security review
          </a>
          <a href={REPO} target="_blank" rel="noreferrer">
            Source on GitHub
          </a>
        </div>
      </Section>
    </div>
  );
}
