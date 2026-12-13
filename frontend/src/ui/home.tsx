import { type ReactNode, useEffect, useRef, useState } from "react";

import { JobMonitor } from "./monitor";
import { Orb } from "./orb";
import { useApp } from "./state";

const EXPLORER = "https://preprod.cardanoscan.io/transaction/";

/** Real preprod transactions. Every beat on this page links to one. */
const BEATS: { label: string; line: string; hash: string }[] = [
  {
    label: "Job made in Lace",
    line: "One signature locked 9 test ADA and the fees.",
    hash: "4d0675c50392eaf21b8adc84449abf3fe84b504e213941b3904986414ceeae63",
  },
  {
    label: "Release 1",
    line: "The hosted bot claimed what had vested: 3.975 ADA.",
    hash: "8b6aa492791250e51a64fb6ad5148df7834eba4f2f69374a1937736022204109",
  },
  {
    label: "Release 2",
    line: "Two minutes later, 2.80 ADA more.",
    hash: "3ac0b4c886b4dba78e27233577f4fed5f32cb0cf914f152e2f8f236c5e437ec7",
  },
  {
    label: "Release 3",
    line: "The last 2.225 ADA, 9 in all. Nobody signed again.",
    hash: "489511b4de842e24827f651aad130d356d4a3e10fd242ffc1f6edc5f774382da",
  },
  {
    label: "Five jobs, one transaction",
    line: "Grouped: 0.260 ADA a job instead of 0.527.",
    hash: "b42d045f20340c70a685436b29cde89c5aaf037bfe2eb6366cbfdc21006fdb57",
  },
  {
    label: "DAO proposal ended",
    line: "Accepted, frozen and ended by bots.",
    hash: "c80617eae9a0727bafcac2a0af9dd02de7572b98ec25d722405430143b3a8cde",
  },
  {
    label: "Settings applied",
    line: "Applied after its delay. Nobody came back.",
    hash: "1ccd5f13b0c78c33ed150b538569eee078396b71c5266ae61d7f638cce8475f5",
  },
  {
    label: "Late bot slashed",
    line: "Its bond fell from 20 to 15 ADA.",
    hash: "f242e721efd17dffb94389596eeca17dcfe8d1ec059355dee477375a3dedd7ca",
  },
];

const STEPS: [string, string][] = [
  ["Lock a budget", "Name the contract, the step and how often. Sign once."],
  ["Any bot can run it", "When the step is due, bots race to send it."],
  ["The chain checks", "The fee pays out only if your contract moves in the same transaction."],
  ["Miss a turn, pay for it", "Bots accept jobs and take turns. A late one loses part of its bond, and you get a share."],
];

const ATTACKS: [string, string][] = [
  ["Run early", "not due, no fee"],
  ["Hit a look alike contract", "the job names one script"],
  ["Keep the released money", "every token goes to the recipient"],
  ["Claim in crumbs to farm fees", "all that vested, or nothing"],
  ["Take more than the fee", "the budget drops by the fee only"],
  ["Frame an honest bot", "only a late turn on a job it accepted costs its bond"],
];

const FAQ: [string, string][] = [
  [
    "Is Heartbeat a bot?",
    "No. It is the set of rules on chain that lets any bot do the work and get paid safely. We run one bot so the network is alive today; anyone can run another with one command.",
  ],
  [
    "What if no bot shows up?",
    "Nothing is lost. The money stays in your contract and the budget stays in the job.",
  ],
  [
    "Which contracts can it run?",
    "The passive steps of IOG's contracts library: vesting releases, DAO accept, freeze and end, and settings that apply after a delay. The library is used unchanged.",
  ],
  ["Can I take my money back?", "Yes. Cancel a job any time from My jobs and the unused budget comes back."],
  ["Is this mainnet?", "No. Everything here runs on Cardano preprod with test ADA."],
];

/** Adds `is-in` once an element scrolls into view. */
function useReveal() {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>(".rv"));
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) {
            en.target.classList.add("is-in");
            io.unobserve(en.target);
          }
        }
      },
      { rootMargin: "0px 0px -12% 0px", threshold: 0.01 },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
}

/** 0 when the element's top reaches the bottom of the screen, 1 when its bottom leaves the top third. */
function useScrollProgress<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [p, setP] = useState(0);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = 0;
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      const total = r.height + vh * 0.55;
      const v = Math.min(1, Math.max(0, (vh - r.top) / total));
      setP(v);
    };
    const on = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    tick();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => {
      window.removeEventListener("scroll", on);
      window.removeEventListener("resize", on);
      cancelAnimationFrame(raf);
    };
  }, []);
  return [ref, p] as const;
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="eb">{children}</p>;
}

/** Real figures from this build, drifting behind the hero. */
const FLOAT: [string, string, string][] = [
  ["tx 8eaa4b25", "6%", "6%"],
  ["0.260 ADA a run", "36%", "5%"],
  ["27 attacks refused", "80%", "9%"],
  ["fee 1 ADA", "90%", "44%"],
  ["every 10 min", "60%", "86%"],
];

function Hero() {
  const { go } = useApp();
  return (
    <section className="h6">
      <div className="h6__frame">
        <div className="h6__float" aria-hidden="true">
          {FLOAT.map(([t, x, y], k) => (
            <span key={t} style={{ left: x, top: y, animationDelay: `${k * -1.6}s` }}>
              {t}
            </span>
          ))}
        </div>
        <div className="h6__in">
          <div className="h6__copy">
            <p className="h6__kicker">
              <span className="h6__dot" /> Live on Cardano preprod
            </p>
            <h1 className="h6__title">
              Contracts that <em>keep their own time.</em>
            </h1>
            <p className="h6__sub">
              Vesting payouts, DAO votes and settings changes, each done the moment it is due. Lock a budget once. A shared
              network of bots does the work, and gets paid only when the chain confirms it.
            </p>
            <div className="h6__cta">
              <button className="gp gp--main" onClick={() => go("create")}>
                Start a job <i aria-hidden="true">→</i>
              </button>
              <a className="gp gp--line" href="#live">
                Watch one run live <i aria-hidden="true">↓</i>
              </a>
            </div>
          </div>
          <div className="h6__art" aria-hidden="true">
            <Orb className="h6__orb" />
          </div>
        </div>
        <div className="h6__foot">
          <span>
            Bot paid only when the contract moves
          </span>
          <span>
            Built on IOG's contracts library
          </span>
          <span>
            <b>27</b> attacks refused by tests
          </span>
        </div>
      </div>
    </section>
  );
}

/** One real job on preprod, read from the chain as you watch. */
function Live() {
  return (
    <section className="sx live" id="live">
      <div className="live__copy">
        <Eyebrow>Running now</Eyebrow>
        <h2 className="sx__title">
          Watch a job <em>run, live.</em>
        </h2>
        <p className="sx__sub">
          This job pays a test wallet about 1.5 ADA every 10 minutes until Dec 21. No one signs anything. When the countdown ends,
          a bot sends the payment and takes its 1 ADA fee, and the run appears in the list with a link to the explorer.
        </p>
      </div>
      <JobMonitor />
    </section>
  );
}

/** One sentence that lights up word by word as you scroll. */
function Statement() {
  const [ref, p] = useScrollProgress<HTMLDivElement>();
  const text =
    "A Cardano contract can't press its own buttons. Vesting doesn't release itself. A vote doesn't close itself. Heartbeat presses them, on time, and a bot earns its fee only when it works.";
  const words = text.split(" ");
  const lit = Math.round(Math.min(1, p * 1.7) * words.length);
  return (
    <section className="st" ref={ref}>
      <p className="st__text" aria-label={text}>
        {words.map((w, k) => (
          <span key={k} className={k < lit ? "on" : ""} aria-hidden="true">
            {w}{" "}
          </span>
        ))}
      </p>
    </section>
  );
}

const USES: { who: string; job: string; detail: string; kind: string }[] = [
  {
    who: "Token teams",
    job: "Vesting payouts",
    detail: "Investors, staff and grants paid on schedule. Each recipient gets every release without signing, and nobody on the team sends anything.",
    kind: "Vesting release",
  },
  {
    who: "DAOs",
    job: "Proposal stages",
    detail: "Accept the draft, end the vote, end the proposal, each the moment it is allowed. No member has to remember.",
    kind: "DAO steps",
  },
  {
    who: "Protocols",
    job: "Timed settings",
    detail: "A parameter change applies the moment its delay is over, not whenever someone wakes up.",
    kind: "Settings apply",
  },
];

/** Who pays for this, in three rows. */
function Uses() {
  const { go } = useApp();
  return (
    <section className="sx" id="uses">
      <Eyebrow>Who it is for</Eyebrow>
      <h2 className="sx__title">
        Any schedule <em>on chain.</em>
      </h2>
      <ol className="uses">
        {USES.map((u, k) => (
          <li key={u.who} className="rv" style={{ ["--d" as string]: `${k * 90}ms` }}>
            <span className="uses__n mono">0{k + 1}</span>
            <div className="uses__who">
              <strong>{u.who}</strong>
              <span>{u.job}</span>
            </div>
            <p>{u.detail}</p>
            <span className="uses__kind mono">{u.kind}</span>
          </li>
        ))}
      </ol>
      <div className="h4__cta">
        <button className="pill pill--light" onClick={() => go("teams")}>
          Costs and how to start <span aria-hidden="true">→</span>
        </button>
        <button className="pill pill--line" onClick={() => go("create")}>
          Create a job
        </button>
      </div>
    </section>
  );
}

function How() {
  const [ref, p] = useScrollProgress<HTMLOListElement>();
  const fill = Math.min(1, Math.max(0, (p - 0.12) / 0.6));
  return (
    <section className="sx" id="how">
      <Eyebrow>How it works</Eyebrow>
      <h2 className="sx__title">
        Four steps. <em>One rule.</em>
      </h2>
      <div className="how">
      <ol className="flow" ref={ref} style={{ ["--fill" as string]: fill }}>
        {STEPS.map(([t, d], k) => {
          const on = fill >= (k + 0.15) / STEPS.length;
          return (
            <li key={t} className={on ? "on" : ""}>
              <span className="flow__n mono">0{k + 1}</span>
              <div>
                <h3>{t}</h3>
                <p>{d}</p>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="how__art dark" aria-hidden="true">
        <Orb className="how__orb" density={0.7} />
        <p className="how__cap mono">{STEPS[Math.min(STEPS.length - 1, Math.floor(fill * STEPS.length))][0]}</p>
      </div>
      </div>
    </section>
  );
}

/** Every beat is a real transaction on preprod. */
function Proof() {
  const [on, setOn] = useState(0);
  const [hold, setHold] = useState(false);
  useEffect(() => {
    if (hold || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => setOn((n) => (n + 1) % BEATS.length), 2600);
    return () => clearInterval(t);
  }, [hold]);
  const W = 1200;
  const seg = W / BEATS.length;
  const pts: string[] = [];
  BEATS.forEach((_, k) => {
    const x = k * seg;
    pts.push(`${x},60`, `${x + seg * 0.38},60`, `${x + seg * 0.44},48`, `${x + seg * 0.5},86`, `${x + seg * 0.56},6`, `${x + seg * 0.62},74`, `${x + seg * 0.68},60`);
  });
  pts.push(`${W},60`);
  const b = BEATS[on];
  return (
    <section className="sx" id="proof">
      <Eyebrow>Proof</Eyebrow>
      <h2 className="sx__title">
        Every beat is a <em>real transaction.</em>
      </h2>
      <div className="ecg rv" onMouseLeave={() => setHold(false)}>
        <svg viewBox={`0 0 ${W} 96`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="ecg-g" x1="0" x2="1">
              <stop offset="0" stopColor="#0b9a63" />
              <stop offset="1" stopColor="#34d399" />
            </linearGradient>
          </defs>
          <polyline className="ecg__base" points={pts.join(" ")} />
          <polyline className="ecg__draw" points={pts.join(" ")} pathLength={1} />
          <rect className="ecg__cur" x={on * seg} y="0" width={seg} height="96" />
        </svg>
        <div className="ecg__hits">
          {BEATS.map((x, k) => (
            <button
              key={x.hash}
              className={k === on ? "on" : ""}
              onMouseEnter={() => {
                setHold(true);
                setOn(k);
              }}
              onFocus={() => setOn(k)}
              onClick={() => setOn(k)}
              aria-label={x.label}
            />
          ))}
        </div>
      </div>
      <div className="ecg__read" key={on}>
        <span className="mono ecg__n">
          {String(on + 1).padStart(2, "0")} / {String(BEATS.length).padStart(2, "0")}
        </span>
        <strong>{b.label}</strong>
        <span className="ecg__line">{b.line}</span>
        <a className="mono ecg__tx" href={EXPLORER + b.hash} target="_blank" rel="noreferrer">
          {b.hash.slice(0, 12)}… ↗
        </a>
      </div>
    </section>
  );
}

function Attacks() {
  const { go } = useApp();
  return (
    <section className="sx" id="safe">
      <Eyebrow>Built to be cheated</Eyebrow>
      <h2 className="sx__title">
        Try it. <em>The chain says no.</em>
      </h2>
      <ul className="strike">
        {ATTACKS.map(([a, why], k) => (
          <li key={a} className="rv" style={{ ["--d" as string]: `${k * 90}ms` }}>
            <span className="strike__a">{a}</span>
            <span className="strike__why">
              <span className="strike__tag mono">refused</span> {why}
            </span>
          </li>
        ))}
      </ul>
      <button className="pill pill--line" onClick={() => go("cheat")}>
        Try to cheat it yourself <span aria-hidden="true">→</span>
      </button>
    </section>
  );
}

function Count({ to, dec = 0 }: { to: number; dec?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [v, setV] = useState(0);
  useEffect(() => {
    const el = ref.current!;
    const io = new IntersectionObserver(([en]) => {
      if (!en.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / 1400);
        setV(to * (1 - Math.pow(1 - k, 3)));
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [to]);
  return <span ref={ref}>{v.toFixed(dec)}</span>;
}

function Numbers() {
  return (
    <section className="nums">
      <div className="rv">
        <p className="nums__v">
          <Count to={27} />
        </p>
        <p className="nums__k">attacks refused by tests</p>
      </div>
      <div className="rv" style={{ ["--d" as string]: "90ms" }}>
        <p className="nums__v">
          <Count to={0.26} dec={2} />
          <small> ADA</small>
        </p>
        <p className="nums__k">network fee a job, grouped</p>
      </div>
      <div className="rv" style={{ ["--d" as string]: "180ms" }}>
        <p className="nums__v">
          <Count to={3} />
        </p>
        <p className="nums__k">releases from one signature</p>
      </div>
    </section>
  );
}

function Operators() {
  return (
    <section className="sx sx--split" id="operators">
      <div>
        <Eyebrow>Run a bot</Eyebrow>
        <h2 className="sx__title">
          Earn fees for keeping <em>contracts on time.</em>
        </h2>
        <p className="sx__sub">Any wallet can be an operator. Clone the repository and start it.</p>
      </div>
      <pre className="term rv">
        <span className="term__bar">
          <i />
          <i />
          <i />
        </span>
        <code>
          <span className="term__l">
            <b>$</b> just bot
          </span>
          <span className="term__l term__o">tick: 0 ran, 0 failed, 1 waiting</span>
          <span className="term__l term__o">
            ran vesting 4d0675c5 via tx3 in <em>8b6aa492…</em>
          </span>
          <span className="term__l term__o">tick: 1 ran, 0 failed, 0 waiting</span>
          <span className="term__l">
            <b>$</b> just bot bond lock 30
          </span>
        </code>
      </pre>
    </section>
  );
}

function Faq() {
  return (
    <section className="sx" id="faq">
      <Eyebrow>Questions</Eyebrow>
      <div className="qa">
        {FAQ.map(([q, a]) => (
          <details key={q}>
            <summary>
              <span>{q}</span>
              <i aria-hidden="true" />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

function Close() {
  const { go } = useApp();
  return (
    <section className="cl">
      <Orb className="cl__orb" density={0.6} />
      <div className="cl__copy">
        <h2 className="cl__title">
          Give your contract
          <br />a <em>heartbeat.</em>
        </h2>
        <div className="h3__cta h3__cta--c">
          <button className="pill pill--light" onClick={() => go("create")}>
            Create a job <span aria-hidden="true">→</span>
          </button>
          <button className="pill pill--line" onClick={() => go("payme")}>
            Try the 2 minute demo
          </button>
        </div>
      </div>
    </section>
  );
}

export function HomeScreen() {
  const { chain } = useApp();
  useReveal();
  return (
    <div className="land3">
      <Hero />
      <Live />
      {chain && !chain.hb ? <p className="notice notice--info">Heartbeat is not deployed on this network yet.</p> : null}
      <Statement />
      <Uses />
      <How />
      <Proof />
      <Attacks />
      <Numbers />
      <Operators />
      <Faq />
      <Close />
    </div>
  );
}
