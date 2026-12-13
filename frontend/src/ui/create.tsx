// Create a job: a vesting schedule that pays itself out, a settings apply
// after its delay, or the steps of a DAO proposal.

import { useEffect, useState } from "react";
import { DAO_STEPS, type DaoStep } from "heartbeat-off-chain";

import {
  budgetFor,
  chainNow,
  createDaoJobs,
  createSettingsJob,
  createVestingJob,
  findProposals,
  findSettings,
  type FoundProposal,
  type Stage,
} from "../lib/actions";
import { plainError } from "../lib/errors";
import { ada, clock, LOVELACE, parseAda, when } from "../lib/format";
import { askWallet, Field, Needs, Notice, SectionTitle, SignNote, StageLine, TxLink } from "./common";
import { useApp } from "./state";

type Kind = "vesting" | "settings" | "dao";

const KINDS: { kind: Kind; label: string; sub: string }[] = [
  { kind: "vesting", label: "Vesting", sub: "Release money on a schedule" },
  { kind: "settings", label: "Settings apply", sub: "Apply a change after its delay" },
  { kind: "dao", label: "DAO steps", sub: "Move a proposal along" },
];

const STEP_LABEL: Record<DaoStep, string> = {
  acceptDraft: "Accept the draft (start voting)",
  endVotingStage: "End voting (freeze the tally)",
  endProposal: "End the proposal",
};

export function CreateScreen() {
  const [kind, setKind] = useState<Kind>("vesting");
  return (
    <div className="screen">
      <SectionTitle index="02" sub="Lock a budget once. Bots run the job when it is due and are paid only if your contract moves.">
        Create a job
      </SectionTitle>
      <div className="seg" role="tablist" aria-label="Job type">
        {KINDS.map((k) => (
          <button
            key={k.kind}
            role="tab"
            aria-selected={kind === k.kind}
            className={`seg__item ${kind === k.kind ? "is-on" : ""}`}
            onClick={() => setKind(k.kind)}
          >
            <strong>{k.label}</strong>
            <span>{k.sub}</span>
          </button>
        ))}
      </div>
      <Needs>
        {kind === "vesting" && <VestingForm />}
        {kind === "settings" && <SettingsForm />}
        {kind === "dao" && <DaoForm />}
      </Needs>
    </div>
  );
}

// ------------------------------------------------------------------ shared

function useNumber(initial: string) {
  const [text, setText] = useState(initial);
  const n = Number(text);
  const ok = text.trim() !== "" && Number.isFinite(n) && n > 0;
  return { text, setText, value: ok ? n : null };
}

function useAda(initial: string) {
  const [text, setText] = useState(initial);
  const value = parseAda(text);
  return { text, setText, value: value !== null && value > 0n ? value : null };
}

/** Fee, turns and grace: the same on every job. */
function useRunTerms() {
  const fee = useAda("2");
  const [turns, setTurns] = useState(false);
  const grace = useNumber("2");
  return {
    fee,
    turns,
    setTurns,
    grace,
    graceMs: turns && grace.value ? Math.round(grace.value * 60_000) : null,
    valid: fee.value !== null && (!turns || grace.value !== null),
  };
}

function RunTerms({ t, showErrors }: { t: ReturnType<typeof useRunTerms>; showErrors: boolean }) {
  const { chain } = useApp();
  const roster = chain?.deployment?.roster;
  return (
    <>
      <Field
        label="Fee per run (ADA)"
        hint="What a bot earns each time it runs the job. 10% of it goes to the protocol treasury."
        error={showErrors && t.fee.value === null ? "Enter an amount in ADA, like 2 or 1.5." : null}
      >
        {(id, d) => (
          <input id={id} aria-describedby={d} inputMode="decimal" value={t.fee.text} onChange={(e) => t.fee.setText(e.target.value)} />
        )}
      </Field>
      <label className="check">
        <input type="checkbox" checked={t.turns} onChange={(e) => t.setTurns(e.target.checked)} />
        <span>
          <strong>Turns mode</strong>
          <span className="muted">
            Bonded operators take turns. A late one loses part of its bond
            {roster ? `: up to ${ada(roster.penalty)}, ${roster.ownerShare}% of it to you` : ""}.
          </span>
        </span>
      </label>
      {t.turns ? (
        <Field
          label="Grace window (minutes)"
          hint="Only the operator on turn may run the job this long after it is due. After that anyone may, and the late operator is slashed."
          error={showErrors && t.grace.value === null ? "Enter a number of minutes." : null}
        >
          {(id, d) => (
            <input id={id} aria-describedby={d} inputMode="decimal" value={t.grace.text} onChange={(e) => t.grace.setText(e.target.value)} />
          )}
        </Field>
      ) : null}
    </>
  );
}

type Done = { lines: { label: string; txHash: string }[]; note: string };

function DoneBox({ done, onAgain }: { done: Done; onAgain(): void }) {
  const { go } = useApp();
  return (
    <div className="done stack">
      <Notice tone="good">{done.note}</Notice>
      <ul className="plain">
        {done.lines.map((l) => (
          <li key={l.txHash}>
            {l.label}: <TxLink hash={l.txHash} />
          </li>
        ))}
      </ul>
      <div className="row">
        <button className="btn" onClick={() => go("jobs")}>
          See my jobs
        </button>
        <button className="btn btn--ghost" onClick={onAgain}>
          Create another
        </button>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- vesting

function VestingForm() {
  const app = useApp();
  const chain = app.chain!;
  const wallet = app.wallet;
  const [recipient, setRecipient] = useState(wallet?.address ?? "");
  const total = useAda("30");
  const releases = useNumber("3");
  const interval = useNumber("5");
  const startIn = useNumber("2");
  const t = useRunTerms();
  const [showErrors, setShowErrors] = useState(false);
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => setRecipient((r) => r || wallet?.address || ""), [wallet?.address]);

  const n = releases.value !== null && Number.isInteger(releases.value) && releases.value <= 50 ? releases.value : null;
  const recipientOk = /^addr(_test)?1[0-9a-z]{20,}$/.test(recipient.trim());
  const budget = t.fee.value !== null && n !== null ? budgetFor(chain, n, t.fee.value) : null;
  const perRelease = total.value !== null && n !== null ? total.value / BigInt(n) : null;
  const tooSmall = perRelease !== null && perRelease < 2n * LOVELACE;
  const valid = recipientOk && total.value !== null && n !== null && interval.value !== null && startIn.value !== null && t.valid && !tooSmall;

  const submit = async () => {
    setShowErrors(true);
    setError(null);
    if (!valid || budget === null) return;
    if (!wallet) return askWallet();
    try {
      setStage("building");
      const start = await chainNow(chain, 0);
      const created = await createVestingJob(
        { chain, wallet },
        {
          recipient: recipient.trim(),
          total: total.value!,
          startTime: start + Math.round(startIn.value! * 60_000),
          releases: n!,
          interval: Math.round(interval.value! * 60_000),
          fee: t.fee.value!,
          budget,
          graceMs: t.graceMs,
        },
        setStage,
      );
      setDone({
        lines: [{ label: "Job created", txHash: created.txHash }],
        note: `Done. The first release is due at ${clock(created.startTime + created.interval, false)}. You do not need to sign again.`,
      });
      app.bump();
    } catch (err) {
      setError(plainError(err, chain.providerName));
    } finally {
      setStage(null);
    }
  };

  if (done) return <DoneBox done={done} onAgain={() => setDone(null)} />;

  return (
    <form
      className="form stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <Field
        label="Recipient"
        hint="Releases can only go here: the forwarder script refuses any other address."
        error={showErrors && !recipientOk ? "Enter a Cardano address that starts with addr_test1." : null}
      >
        {(id, d) => <input id={id} aria-describedby={d} className="mono" value={recipient} onChange={(e) => setRecipient(e.target.value)} />}
      </Field>
      <div className="grid2">
        <Field label="Total to vest (ADA)" hint="Split evenly over the releases." error={showErrors && total.value === null ? "Enter an amount in ADA." : null}>
          {(id, d) => <input id={id} aria-describedby={d} inputMode="decimal" value={total.text} onChange={(e) => total.setText(e.target.value)} />}
        </Field>
        <Field
          label="Releases"
          hint="How many times money is released."
          error={showErrors && n === null ? "A whole number from 1 to 50." : tooSmall ? "Each release must be at least 2 ADA." : null}
        >
          {(id, d) => <input id={id} aria-describedby={d} inputMode="numeric" value={releases.text} onChange={(e) => releases.setText(e.target.value)} />}
        </Field>
        <Field label="Every (minutes)" hint="Time between releases." error={showErrors && interval.value === null ? "Enter a number of minutes." : null}>
          {(id, d) => <input id={id} aria-describedby={d} inputMode="decimal" value={interval.text} onChange={(e) => interval.setText(e.target.value)} />}
        </Field>
        <Field label="Starts in (minutes)" hint="The first release comes one interval after the start." error={showErrors && startIn.value === null ? "Enter a number of minutes." : null}>
          {(id, d) => <input id={id} aria-describedby={d} inputMode="decimal" value={startIn.text} onChange={(e) => startIn.setText(e.target.value)} />}
        </Field>
      </div>
      <RunTerms t={t} showErrors={showErrors} />
      {budget !== null && total.value !== null ? (
        <dl className="facts">
          <div>
            <dt>You lock</dt>
            <dd>{ada(total.value + budget)}</dd>
          </div>
          <div>
            <dt>Per release</dt>
            <dd>{perRelease !== null ? ada(perRelease) : "…"}</dd>
          </div>
          <div>
            <dt>Bot budget</dt>
            <dd>{ada(budget)}</dd>
          </div>
          <div>
            <dt>Comes back</dt>
            <dd>what the bots do not use</dd>
          </div>
        </dl>
      ) : null}
      <button className="btn btn--big" type="submit" disabled={!!stage}>
        {stage ? "Working…" : "Create the vesting job"}
      </button>
      <SignNote />
      <StageLine stage={stage} />
      {error ? <Notice tone="bad">{error}</Notice> : null}
    </form>
  );
}

// ---------------------------------------------------------------- settings

function SettingsForm() {
  const app = useApp();
  const chain = app.chain!;
  const wallet = app.wallet;
  const [policy, setPolicy] = useState("");
  const [found, setFound] = useState<{ nextApply: number | null } | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const t = useRunTerms();
  const [showErrors, setShowErrors] = useState(false);
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const policyOk = /^[0-9a-f]{56}$/.test(policy.trim());

  const look = async () => {
    setFound(null);
    setLookError(null);
    if (!policyOk) return setLookError("A policy id is 56 letters and digits from 0 to f.");
    setLooking(true);
    try {
      const f = await findSettings(chain, policy.trim());
      setFound({ nextApply: f.nextApply });
    } catch (err) {
      setLookError(plainError(err, chain.providerName));
    } finally {
      setLooking(false);
    }
  };

  const submit = async () => {
    setShowErrors(true);
    setError(null);
    if (!found || found.nextApply === null || !t.valid) return;
    if (!wallet) return askWallet();
    try {
      const r = await createSettingsJob({ chain, wallet }, policy.trim(), { fee: t.fee.value!, budget: budgetFor(chain, 1, t.fee.value!), graceMs: t.graceMs }, setStage);
      setDone({ lines: [{ label: "Job created", txHash: r.txHash }], note: `Done. A bot applies the change at ${when(r.due)}.` });
      app.bump();
    } catch (err) {
      setError(plainError(err, chain.providerName));
    } finally {
      setStage(null);
    }
  };

  if (done) return <DoneBox done={done} onAgain={() => setDone(null)} />;

  return (
    <form
      className="form stack"
      onSubmit={(e) => {
        e.preventDefault();
        void (found ? submit() : look());
      }}
    >
      <p className="muted">
        A settings instance from the Contracts Library holds a proposed change that can be applied only after a delay. This job applies
        it the moment it may.
      </p>
      <Field label="Settings policy id" hint="The policy id of the instance's settings token." error={lookError}>
        {(id, d) => (
          <input
            id={id}
            aria-describedby={d}
            className="mono"
            value={policy}
            onChange={(e) => {
              setPolicy(e.target.value);
              setFound(null);
            }}
          />
        )}
      </Field>
      {!found ? (
        <button className="btn btn--ghost" type="button" onClick={look} disabled={looking}>
          {looking ? "Looking…" : "Find the instance"}
        </button>
      ) : found.nextApply === null ? (
        <Notice>Nothing is waiting to be applied on that instance. Propose a change first.</Notice>
      ) : (
        <>
          <Notice tone="good">A change is waiting. It may be applied from {when(found.nextApply)}.</Notice>
          <RunTerms t={t} showErrors={showErrors} />
          {t.fee.value !== null ? (
            <p className="muted">
              You lock {ada(budgetFor(chain, 1, t.fee.value))}. What the bot does not use comes back to you.
            </p>
          ) : null}
          <button className="btn btn--big" type="submit" disabled={!!stage}>
            {stage ? "Working…" : "Create the apply job"}
          </button>
          <SignNote />
        </>
      )}
      <StageLine stage={stage} />
      {error ? <Notice tone="bad">{error}</Notice> : null}
    </form>
  );
}

// --------------------------------------------------------------------- DAO

function DaoForm() {
  const app = useApp();
  const chain = app.chain!;
  const wallet = app.wallet;
  const [policy, setPolicy] = useState("");
  const [proposals, setProposals] = useState<FoundProposal[] | null>(null);
  const [pick, setPick] = useState<string>("");
  const [steps, setSteps] = useState<DaoStep[]>([...DAO_STEPS]);
  const [lookError, setLookError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const t = useRunTerms();
  const [showErrors, setShowErrors] = useState(false);
  const [stage, setStage] = useState<{ step: DaoStep; stage: Stage } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  const policyOk = /^[0-9a-f]{56}$/.test(policy.trim());

  const look = async () => {
    setProposals(null);
    setLookError(null);
    if (!policyOk) return setLookError("A policy id is 56 letters and digits from 0 to f.");
    setLooking(true);
    try {
      const p = await findProposals(chain, policy.trim());
      setProposals(p);
      setPick(p[0]?.name ?? "");
    } catch (err) {
      setLookError(plainError(err, chain.providerName));
    } finally {
      setLooking(false);
    }
  };

  const chosen = proposals?.find((p) => p.name === pick) ?? null;
  // Steps already behind the proposal can not be run any more.
  const open = chosen?.step ? DAO_STEPS.slice(DAO_STEPS.indexOf(chosen.step)) : [];

  const submit = async () => {
    setShowErrors(true);
    setError(null);
    const picked = steps.filter((s) => open.includes(s));
    if (!chosen || picked.length === 0 || !t.valid) return;
    if (!wallet) return askWallet();
    try {
      const r = await createDaoJobs(
        { chain, wallet },
        policy.trim(),
        chosen.name,
        picked,
        { fee: t.fee.value!, budget: budgetFor(chain, 1, t.fee.value!), graceMs: t.graceMs },
        (step, s) => setStage({ step, stage: s }),
      );
      setDone({
        lines: r.map((x) => ({ label: STEP_LABEL[x.step], txHash: x.txHash })),
        note: `Done. ${r.length === 1 ? "One job" : `${r.length} jobs`} will move the proposal along as each step opens.`,
      });
      app.bump();
    } catch (err) {
      setError(plainError(err, chain.providerName));
    } finally {
      setStage(null);
    }
  };

  if (done) return <DoneBox done={done} onAgain={() => setDone(null)} />;

  return (
    <form
      className="form stack"
      onSubmit={(e) => {
        e.preventDefault();
        void (chosen ? submit() : look());
      }}
    >
      <p className="muted">
        A Contracts Library DAO proposal moves from draft to voting to ended only when someone sends the step. One job per step, each
        signed once now.
      </p>
      <Field label="Proposal policy id" hint="The policy id of the DAO's proposal tokens." error={lookError}>
        {(id, d) => (
          <input
            id={id}
            aria-describedby={d}
            className="mono"
            value={policy}
            onChange={(e) => {
              setPolicy(e.target.value);
              setProposals(null);
            }}
          />
        )}
      </Field>
      {!proposals ? (
        <button className="btn btn--ghost" type="button" onClick={look} disabled={looking}>
          {looking ? "Looking…" : "Find the proposals"}
        </button>
      ) : (
        <>
          <Field label="Proposal" hint={`${proposals.length} found on this policy.`}>
            {(id, d) => (
              <select id={id} aria-describedby={d} value={pick} onChange={(e) => setPick(e.target.value)}>
                {proposals.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name.slice(0, 16)}… · {p.step ? `next: ${STEP_LABEL[p.step].split(" (")[0]}` : "ended"}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {open.length === 0 ? (
            <Notice>This proposal has ended. Nothing is left to run.</Notice>
          ) : (
            <>
              <fieldset className="checks">
                <legend>Steps to automate</legend>
                {open.map((s) => (
                  <label className="check" key={s}>
                    <input
                      type="checkbox"
                      checked={steps.includes(s)}
                      onChange={(e) => setSteps((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))}
                    />
                    <span>{STEP_LABEL[s]}</span>
                  </label>
                ))}
                {showErrors && steps.filter((s) => open.includes(s)).length === 0 ? (
                  <span className="field__error">Pick at least one step.</span>
                ) : null}
              </fieldset>
              <RunTerms t={t} showErrors={showErrors} />
              {t.fee.value !== null ? (
                <p className="muted">You lock {ada(budgetFor(chain, 1, t.fee.value))} per step. What a bot does not use comes back to you.</p>
              ) : null}
              <button className="btn btn--big" type="submit" disabled={!!stage}>
                {stage ? `Working on: ${STEP_LABEL[stage.step].split(" (")[0]}` : "Create the step jobs"}
              </button>
              <SignNote />
            </>
          )}
        </>
      )}
      <StageLine stage={stage?.stage ?? null} />
      {error ? <Notice tone="bad">{error}</Notice> : null}
    </form>
  );
}
