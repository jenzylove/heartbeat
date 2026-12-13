import { useEffect, useRef, useState } from "react";

import { useApp } from "./state";

const EXPLORER = "https://preprod.cardanoscan.io/transaction/";

/** Real preprod transactions: the Lace run of Dec 13 and the showcase of Dec 12. */
const RELEASES = [
  { label: "Release 1", hash: "8b6aa492791250e51a64fb6ad5148df7834eba4f2f69374a1937736022204109" },
  { label: "Release 2", hash: "3ac0b4c886b4dba78e27233577f4fed5f32cb0cf914f152e2f8f236c5e437ec7" },
  { label: "Release 3", hash: "489511b4de842e24827f651aad130d356d4a3e10fd242ffc1f6edc5f774382da" },
];

const PROOF: { what: string; detail: string; txs: string[] }[] = [
  {
    what: "Pay me, from this app with Lace",
    detail: "One signature made the job. The hosted bot sent all three releases.",
    txs: ["4d0675c50392eaf21b8adc84449abf3fe84b504e213941b3904986414ceeae63", ...RELEASES.map((r) => r.hash)],
  },
  {
    what: "Five vesting jobs in one transaction",
    detail: "Grouped, the network fee was 0.260 ADA a job, against 0.527 run alone.",
    txs: ["b42d045f20340c70a685436b29cde89c5aaf037bfe2eb6366cbfdc21006fdb57"],
  },
  {
    what: "A DAO proposal, accepted, frozen and ended by bots",
    detail: "Three library steps, each paid to the bot that ran it.",
    txs: [
      "6a4517de58cb8a1fc7b87087e1321d42a3f5f692f50e78d9b3ed1966a91260fc",
      "af1947c138532f066b35351966876752860d9b1c4f00ba1b2408432d8360eb7f",
      "c80617eae9a0727bafcac2a0af9dd02de7572b98ec25d722405430143b3a8cde",
    ],
  },
  {
    what: "A settings change applied after its delay",
    detail: "Nobody had to come back and press apply.",
    txs: ["1ccd5f13b0c78c33ed150b538569eee078396b71c5266ae61d7f638cce8475f5"],
  },
  {
    what: "A late bot slashed",
    detail: "Operator B missed its turn. Its bond went from 20 to 15 ADA, half of it to the job owner.",
    txs: ["f242e721efd17dffb94389596eeca17dcfe8d1ec059355dee477375a3dedd7ca"],
  },
];

const ATTACKS: [string, string][] = [
  ["Run early to collect the fee", "The job will not pay before it is due, and only once per period."],
  ["Run against a look-alike contract", "The job names one script and one instance. A copy does not count."],
  ["Keep the vested money", "The forwarder sends every released token to the recipient, or the claim fails."],
  ["Claim a little at a time to farm fees", "The forwarder accepts a claim only for everything that has vested."],
  ["Take more than the fee", "The budget may drop by the fee and nothing more."],
  ["Slash a bot that was on time", "A slash needs the late run in the same transaction, after the grace window."],
];

const FAQ: [string, string][] = [
  [
    "Is Heartbeat a bot?",
    "No. Heartbeat is the set of rules on chain that lets any bot do the work and get paid safely. We run one bot so the network is alive today; anyone can run another with one command.",
  ],
  [
    "What stops a bot from taking my budget?",
    "The job script. It pays the fee only when the contract the job names moves in the same transaction, with the step the job allows, at or after the due time.",
  ],
  [
    "What if no bot shows up?",
    "Nothing is lost: the money stays in your contract and the budget stays in the job. In turns mode a bonded operator who misses its turn loses part of its bond, and you get a share.",
  ],
  [
    "Which contracts can it run today?",
    "The passive steps of IOG's contracts library: vesting releases, DAO accept, freeze and end, and settings that apply after a delay. The library's validators are used unchanged.",
  ],
  ["Can I take my money back?", "Yes. Cancel a job any time from My jobs; the unused budget comes back to you."],
  ["Is this mainnet?", "No. Everything here runs on Cardano's preprod test network with test ADA."],
];

/** Fades sections in as they scroll into view. */
function useReveal() {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll<HTMLElement>(".reveal"));
    if (!("IntersectionObserver" in window)) {
      els.forEach((e) => e.classList.add("is-in"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) {
            en.target.classList.add("is-in");
            io.unobserve(en.target);
          }
        }
      },
      { rootMargin: "0px 0px -40px 0px", threshold: 0.01 },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
}

type Beat = { kind: "run" | "flat"; label: string; hash: string };

/** The hero: a monitor trace where every beat is a real run, and one flatlines. */
function Monitor() {
  const beats: Beat[] = [
    { kind: "run", ...RELEASES[0] },
    { kind: "run", ...RELEASES[1] },
    { kind: "flat", label: "Run early", hash: "" },
    { kind: "run", ...RELEASES[2] },
  ];
  const [on, setOn] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    timer.current = setInterval(() => setOn((i) => (i + 1) % beats.length), 2200);
    return () => clearInterval(timer.current);
  }, []);
  const W = 1000;
  const seg = W / beats.length;
  const pts: string[] = [];
  beats.forEach((b, i) => {
    const x = i * seg;
    if (b.kind === "run") {
      pts.push(
        `${x},70`,
        `${x + seg * 0.35},70`,
        `${x + seg * 0.42},52`,
        `${x + seg * 0.5},108`,
        `${x + seg * 0.58},8`,
        `${x + seg * 0.66},88`,
        `${x + seg * 0.72},70`,
      );
    } else {
      pts.push(`${x},70`);
    }
  });
  pts.push(`${W},70`);
  const b = beats[on];
  return (
    <figure className="monitor" aria-label="Each beat is a job run on preprod; a run that does not move the contract is refused">
      <div className="monitor__screen">
        <svg viewBox={`0 0 ${W} 120`} preserveAspectRatio="none" className="monitor__svg" aria-hidden="true">
          <defs>
            <linearGradient id="hb-fade" x1="0" x2="1">
              <stop offset="0" stopColor="currentColor" stopOpacity="0.15" />
              <stop offset="1" stopColor="currentColor" stopOpacity="1" />
            </linearGradient>
          </defs>
          <polyline className="monitor__base" points={pts.join(" ")} />
          <polyline key={on} className="monitor__trace" points={pts.join(" ")} pathLength={1} />
          <rect className={`monitor__cursor ${b.kind === "flat" ? "is-flat" : ""}`} x={on * seg} y="0" width={seg} height="120" />
        </svg>
        <ol className="monitor__marks" aria-hidden="true">
          {beats.map((x, i) => (
            <li key={i} className={`${x.kind === "flat" ? "is-flat" : ""} ${i === on ? "is-on" : ""}`}>
              {x.label}
            </li>
          ))}
        </ol>
      </div>
      <figcaption className="monitor__read">
        {b.kind === "run" ? (
          <>
            <span className="tag tag--ok">paid</span>
            <span className="monitor__text">
              {b.label}: the vesting contract moved, the recipient got 3 ADA, the bot earned its 2 ADA fee.
            </span>
            <a className="mono monitor__tx" href={EXPLORER + b.hash} target="_blank" rel="noreferrer">
              {b.hash.slice(0, 10)}… ↗
            </a>
          </>
        ) : (
          <>
            <span className="tag tag--bad">refused</span>
            <span className="monitor__text">A bot tries to run before the job is due. The contract cannot move, so the job pays nothing.</span>
          </>
        )}
      </figcaption>
    </figure>
  );
}

export function HomeScreen() {
  const { go, chain } = useApp();
  useReveal();
  return (
    <div className="land">
      <section className="hero2">
        <p className="eyebrow">
          <span className="dot" /> Live on Cardano preprod
        </p>
        <h1 className="hero2__title">
          Contracts that <span className="hl">keep time.</span>
        </h1>
        <p className="hero2__lede">
          Heartbeat is a shared network of bots for Cardano. It runs your contract's due steps, from vesting releases
          to DAO stages, and a bot is paid only when your contract actually moves.
        </p>
        <div className="hero2__cta">
          <button className="btn btn--big" onClick={() => go("payme")}>
            Get paid every 2 minutes
          </button>
          <button className="link" onClick={() => go("network")}>
            See the network <span aria-hidden="true">→</span>
          </button>
        </div>
        <Monitor />
        {chain && !chain.hb ? <p className="notice notice--info">Heartbeat is not deployed on this network yet.</p> : null}
      </section>

      <section className="sec reveal" id="problem">
        <p className="sec__n">01 · The problem</p>
        <h2 className="sec__title">A Cardano contract cannot press its own buttons.</h2>
        <div className="sec__body">
          <p>
            A vesting schedule does not pay anyone when the date comes. A DAO proposal does not close itself when voting
            ends. A settings change does not apply itself after its delay. Someone has to send a transaction, every time.
          </p>
          <p>
            Today that someone is a server each team runs on its own, or a person who has to remember. When the server is
            down or the person forgets, the money just sits there.
          </p>
        </div>
      </section>

      <section className="sec reveal" id="how">
        <p className="sec__n">02 · How it works</p>
        <h2 className="sec__title">No move, no pay.</h2>
        <ol className="spine">
          <li>
            <h3>You lock a budget in a job</h3>
            <p>
              The job names one contract, the step to run on it, and how often. It holds the fee for every run. One
              signature, then you are done.
            </p>
          </li>
          <li>
            <h3>When it is due, any bot may run it</h3>
            <p>
              Bots watch the chain for due jobs. The first one to send the step earns the fee. In turns mode, bonded
              operators take turns.
            </p>
          </li>
          <li>
            <h3>The chain checks the work in the same transaction</h3>
            <p>
              The job script pays the bot only if your contract moves in that same transaction, with the step you
              allowed, at or after the due time. A transaction that cheats is refused before it lands.
            </p>
          </li>
          <li>
            <h3>The money goes where it should</h3>
            <p>
              A vesting release passes through a forwarder that sends every token to the recipient. The bot keeps its fee
              and nothing else.
            </p>
          </li>
          <li>
            <h3>A late bot pays you</h3>
            <p>An operator who misses its turn can be slashed by the next bot. Part of its bond goes to you, the job owner.</p>
          </li>
        </ol>
      </section>

      <section className="sec reveal" id="runs">
        <p className="sec__n">03 · What it runs today</p>
        <h2 className="sec__title">The passive steps of IOG's contracts library.</h2>
        <div className="rows">
          <details open>
            <summary>
              <span>Vesting releases</span>
              <span className="rows__meta">linear vesting</span>
            </summary>
            <p>
              Lock tokens on a schedule and name a recipient. A bot claims each release on time and the recipient never
              signs again. Up to five releases share one transaction, which halves the network fee per job.
            </p>
          </details>
          <details>
            <summary>
              <span>DAO stages</span>
              <span className="rows__meta">DAO proposal</span>
            </summary>
            <p>A bot accepts the draft, freezes the vote when voting ends, and ends the proposal, each step paid on its own.</p>
          </details>
          <details>
            <summary>
              <span>Settings that apply after a delay</span>
              <span className="rows__meta">settings</span>
            </summary>
            <p>Propose a change; when the delay passes, a bot applies it. Nobody has to come back.</p>
          </details>
          <details>
            <summary>
              <span>Turns, bonds and slashing</span>
              <span className="rows__meta">roster</span>
            </summary>
            <p>
              Operators lock a bond and take turns. The roster is itself a library settings instance, so changes to it wait
              for their delay too.
            </p>
          </details>
        </div>
        <button className="link" onClick={() => go("create")}>
          Create a job <span aria-hidden="true">→</span>
        </button>
      </section>

      <section className="sec reveal" id="try">
        <p className="sec__n">04 · Try it</p>
        <h2 className="sec__title">Sign once. Get paid three times.</h2>
        <div className="sec__body">
          <p>
            Connect Lace on preprod and lock 9 test ADA. A bot pays you 3 ADA every 2 minutes, three times, and earns its
            fee only by doing it. You can close the page; the money still arrives.
          </p>
        </div>
        <div className="try">
          <button className="btn btn--big" onClick={() => go("payme")}>
            Start the 2 minute demo
          </button>
          <button className="link" onClick={() => go("jobs")}>
            Or watch your jobs <span aria-hidden="true">→</span>
          </button>
        </div>
      </section>

      <section className="sec reveal" id="safe">
        <p className="sec__n">05 · Built to be cheated</p>
        <h2 className="sec__title">Every way a bot could cheat is refused on chain.</h2>
        <ul className="attacks">
          {ATTACKS.map(([a, why]) => (
            <li key={a}>
              <span className="attacks__x" aria-hidden="true" />
              <div>
                <strong>{a}</strong>
                <p>{why}</p>
              </div>
            </li>
          ))}
        </ul>
        <p className="sec__note">
          24 attacks in all, each with the tests that refuse it, printed by <code>just test</code>.
        </p>
        <button className="link" onClick={() => go("cheat")}>
          Try to cheat it yourself <span aria-hidden="true">→</span>
        </button>
      </section>

      <section className="sec reveal" id="proof">
        <p className="sec__n">06 · Proof</p>
        <h2 className="sec__title">It already runs on preprod.</h2>
        <ol className="proof">
          {PROOF.map((p) => (
            <li key={p.what}>
              <div>
                <strong>{p.what}</strong>
                <p>{p.detail}</p>
              </div>
              <div className="proof__txs">
                {p.txs.map((h) => (
                  <a key={h} className="mono" href={EXPLORER + h} target="_blank" rel="noreferrer">
                    {h.slice(0, 8)}… ↗
                  </a>
                ))}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="sec reveal" id="operators">
        <p className="sec__n">07 · Run a bot</p>
        <h2 className="sec__title">Earn fees for keeping contracts on time.</h2>
        <div className="sec__body">
          <p>
            Any wallet can be an operator. Clone the repository, add a test wallet, and start the bot. It finds due jobs,
            builds each run from Heartbeat's Tx3 templates, and groups vesting claims to save fees.
          </p>
        </div>
        <pre className="cmd">
          <code>
            <span className="cmd__p">$</span> just bot{"\n"}
            <span className="cmd__c"># lock a 30 ADA bond to take turns</span>
            {"\n"}
            <span className="cmd__p">$</span> just bot bond lock 30
          </code>
        </pre>
      </section>

      <section className="sec reveal" id="faq">
        <p className="sec__n">08 · Questions</p>
        <h2 className="sec__title">Plain answers.</h2>
        <div className="rows">
          {FAQ.map(([q, a], i) => (
            <details key={q} open={i === 0}>
              <summary>
                <span>{q}</span>
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>

      <section className="close reveal">
        <h2 className="close__title">
          Give your contract a <span className="hl">heartbeat.</span>
        </h2>
        <div className="hero2__cta hero2__cta--center">
          <button className="btn btn--big" onClick={() => go("create")}>
            Create a job
          </button>
          <button className="link" onClick={() => go("payme")}>
            Try the 2 minute demo <span aria-hidden="true">→</span>
          </button>
        </div>
      </section>
    </div>
  );
}
