//// Unit tests for the job contract: every rule in `spec/heartbeat.md` §4 and
//// the attacks listed in §9.

use aiken/fuzz
use aiken/interval
use cardano/address.{from_script}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, NoDatum, Output, Transaction}
use heartbeat/job_rules.{run_window, validate_mint, validate_spend}
use heartbeat/tests/kit.{
  job_datum, job_hash, job_input, job_input_at, job_name, job_output, op_a, op_b,
  other_hash, owner_key, params, pay, ref, refund, roster_input, spend,
  target_continuation, target_hash, target_input, target_ref, treasury, turns,
  tx_a, tx_at, tx_b,
}
use heartbeat/types.{
  Burn, ByRef, ByToken, Cancel, Create, Follow, JobDatum, Once, Recurring, Run,
  Sweep, TopUp,
}
use heartbeat/utils.{advance}

/// Target actions, as the library vesting validator numbers them.
type Act {
  Claim
  Recover
}

const budget = 10_000_000

/// After one run: the operator keeps 450_000 and 50_000 stays as owed.
const left = 9_550_000

fn next_datum() -> JobDatum {
  JobDatum {
    ..job_datum(),
    anchor: Follow(0),
    schedule: Recurring { next_due: 11_000, interval: 1_000 },
    owed: 50_000,
  }
}

fn run_tx(now: Int, job_out: Output) -> Transaction {
  tx_at(
    now,
    [target_input(), job_input(job_datum(), budget)],
    [target_continuation(), job_out],
    [
      spend(target_input().output_reference, Claim),
      spend(job_input(job_datum(), budget).output_reference, Run(Some(0))),
    ],
  )
}

fn run_ok(d: JobDatum, tx: Transaction) -> Bool {
  validate_spend(params(), d, Run(Some(0)), ref(tx_b, 1), tx)
}

// ------------------------------------------------------------- happy path

test run_on_time() {
  run_ok(
    job_datum(),
    run_tx(10_100, job_output(job_name(), next_datum(), left)),
  )
}

test run_operator_may_leave_more() {
  run_ok(
    job_datum(),
    run_tx(10_100, job_output(job_name(), next_datum(), left + 1)),
  )
}

// ------------------------------------------------------------------ timing

test run_too_early() fail {
  run_ok(job_datum(), run_tx(9_999, job_output(job_name(), next_datum(), left)))
}

test run_needs_a_lower_bound() fail {
  let tx = run_tx(10_100, job_output(job_name(), next_datum(), left))
  run_ok(
    job_datum(),
    Transaction { ..tx, validity_range: interval.before(20_000) },
  )
}

test run_needs_an_upper_bound() fail {
  let tx = run_tx(10_100, job_output(job_name(), next_datum(), left))
  run_ok(
    job_datum(),
    Transaction { ..tx, validity_range: interval.after(10_100) },
  )
}

test run_window_at_the_limit() {
  let tx = run_tx(10_100, job_output(job_name(), next_datum(), left))
  run_ok(
    job_datum(),
    Transaction {
      ..tx,
      validity_range: interval.between(10_100, 10_100 + run_window),
    },
  )
}

/// A wide window would let a late run claim an old "now" and be paid for
/// every missed period, one run at a time.
test run_window_too_long() fail {
  let tx = run_tx(10_100, job_output(job_name(), next_datum(), left))
  run_ok(
    job_datum(),
    Transaction {
      ..tx,
      validity_range: interval.between(10_100, 10_100 + run_window + 1),
    },
  )
}

/// A late run catches up past every missed period and is paid once.
test run_catch_up_pays_once() {
  let late = next_datum()
  let caught_up = JobDatum {
    ..late,
    schedule: Recurring { next_due: 14_000, interval: 1_000 },
  }
  run_ok(job_datum(), run_tx(13_500, job_output(job_name(), caught_up, left)))
}

test run_catch_up_must_skip_missed_periods() fail {
  // Advancing by one interval only would leave the job due again at once.
  run_ok(
    job_datum(),
    run_tx(13_500, job_output(job_name(), next_datum(), left)),
  )
}

test prop_advance_is_after_now(
  (n, i, k) via fuzz.tuple3(
    fuzz.int_between(0, 1_000_000),
    fuzz.int_between(1, 10_000),
    fuzz.int_between(0, 1_000_000),
  ),
) {
  let now = n + k
  let next = advance(n, i, now)
  and {
    next > now,
    next - i <= now,
    ( next - n ) % i == 0,
  }
}

// ------------------------------------------------------------ fee accounting

test run_operator_takes_too_much() fail {
  run_ok(
    job_datum(),
    run_tx(10_100, job_output(job_name(), next_datum(), left - 1)),
  )
}

test run_must_record_the_cut() fail {
  run_ok(
    job_datum(),
    run_tx(
      10_100,
      job_output(job_name(), JobDatum { ..next_datum(), owed: 0 }, left),
    ),
  )
}

test run_cannot_change_the_fee() fail {
  run_ok(
    job_datum(),
    run_tx(
      10_100,
      job_output(job_name(), JobDatum { ..next_datum(), fee: 900_000 }, left),
    ),
  )
}

test run_continuation_holds_only_ada_and_the_nft() fail {
  let out = job_output(job_name(), next_datum(), left)
  run_ok(
    job_datum(),
    run_tx(
      10_100,
      Output { ..out, value: assets.add(out.value, other_hash, "junk", 1) },
    ),
  )
}

test run_continuation_stays_at_the_job_address() fail {
  let out = job_output(job_name(), next_datum(), left)
  run_ok(
    job_datum(),
    run_tx(10_100, Output { ..out, address: from_script(other_hash) }),
  )
}

// ------------------------------------------------------------ pay on proof

/// Cheap copy: a look-alike UTxO at another script with the same datum.
test run_rejects_a_copy_at_another_script() fail {
  let fake = Input {
    ..target_input(),
    output: Output { ..target_input().output, address: from_script(other_hash) },
  }
  let tx = tx_at(
    10_100,
    [fake, job_input(job_datum(), budget)],
    [target_continuation(), job_output(job_name(), next_datum(), left)],
    [spend(target_ref(), Claim), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(job_datum(), tx)
}

/// Another instance of the same target script is not the job's target.
test run_rejects_another_instance() fail {
  let other = Input { ..target_input(), output_reference: ref(tx_a, 5) }
  let tx = tx_at(
    10_100,
    [other, job_input(job_datum(), budget)],
    [target_continuation(), job_output(job_name(), next_datum(), left)],
    [spend(ref(tx_a, 5), Claim), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(job_datum(), tx)
}

test run_needs_the_target_spent() fail {
  let tx = tx_at(
    10_100,
    [target_input(), job_input(job_datum(), budget)],
    [target_continuation(), job_output(job_name(), next_datum(), left)],
    [spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(job_datum(), tx)
}

test run_needs_an_allowed_action() fail {
  let tx = tx_at(
    10_100,
    [target_input(), job_input(job_datum(), budget)],
    [target_continuation(), job_output(job_name(), next_datum(), left)],
    [spend(target_ref(), Recover), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(job_datum(), tx)
}

test run_target_continuation_keeps_its_datum() fail {
  let moved = Output { ..target_continuation(), datum: InlineDatum("other") }
  let tx = tx_at(
    10_100,
    [target_input(), job_input(job_datum(), budget)],
    [moved, job_output(job_name(), next_datum(), left)],
    [spend(target_ref(), Claim), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(job_datum(), tx)
}

test run_anchor_follows_the_continuation() fail {
  run_ok(
    job_datum(),
    run_tx(
      10_100,
      job_output(
        job_name(),
        JobDatum { ..next_datum(), anchor: ByRef(ref(tx_a, 0)) },
        left,
      ),
    ),
  )
}

/// Double target: two jobs on the same anchor in one transaction. One move of
/// the target may pay one job only.
test run_two_jobs_one_target() fail {
  let second_name = job_rules.job_name(ref(tx_b, 8))
  let second = job_input_at(ref(tx_b, 2), second_name, job_datum(), budget)
  let tx = tx_at(
    10_100,
    [target_input(), job_input(job_datum(), budget), second],
    [
      target_continuation(),
      job_output(job_name(), next_datum(), left),
      job_output(second_name, next_datum(), left),
    ],
    [
      spend(target_ref(), Claim),
      spend(ref(tx_b, 1), Run(Some(0))),
      spend(ref(tx_b, 2), Run(Some(0))),
    ],
  )
  run_ok(job_datum(), tx)
}

/// Grouped runs: two jobs on two targets in one transaction both pass.
test run_grouped() {
  let second_target_ref = ref(tx_a, 3)
  let second_target = Input {
    ..target_input(),
    output_reference: second_target_ref,
  }
  let second_name = job_rules.job_name(ref(tx_b, 8))
  let second_datum = JobDatum {
    ..job_datum(),
    anchor: ByRef(second_target_ref),
  }
  let second = job_input_at(ref(tx_b, 2), second_name, second_datum, budget)
  let tx = tx_at(
    10_100,
    [target_input(), second_target, job_input(job_datum(), budget), second],
    [
      target_continuation(),
      target_continuation(),
      job_output(job_name(), next_datum(), left),
      job_output(
        second_name,
        JobDatum { ..next_datum(), anchor: Follow(1) },
        left,
      ),
    ],
    [
      spend(target_ref(), Claim),
      spend(second_target_ref, Claim),
      spend(ref(tx_b, 1), Run(Some(0))),
      spend(ref(tx_b, 2), Run(Some(1))),
    ],
  )
  and {
    validate_spend(params(), job_datum(), Run(Some(0)), ref(tx_b, 1), tx),
    validate_spend(params(), second_datum, Run(Some(1)), ref(tx_b, 2), tx),
  }
}

// ------------------------------------------------------------ closing runs

fn closing_tx(job: Input, outputs: List<Output>, burn: Int) -> Transaction {
  let tx = tx_at(
    10_100,
    [target_input(), job],
    outputs,
    [spend(target_ref(), Claim), spend(job.output_reference, Run(None))],
  )
  Transaction { ..tx, mint: assets.from_asset(job_hash, job_name(), burn) }
}

/// The final claim: the target does not continue, so the job closes.
test run_final_closes_and_refunds() {
  let d = JobDatum { ..job_datum(), owed: 950_000 }
  // owed becomes 1_000_000, at the treasury minimum: it is paid.
  let tx = closing_tx(
    job_input(d, budget),
    [
      pay(treasury(), 1_000_000, job_name()),
      pay(refund(), left - 1_000_000, job_name()),
    ],
    -1,
  )
  validate_spend(params(), d, Run(None), ref(tx_b, 1), tx)
}

test run_final_must_burn() fail {
  let d = JobDatum { ..job_datum(), owed: 950_000 }
  let tx = closing_tx(
    job_input(d, budget),
    [
      pay(treasury(), 1_000_000, job_name()),
      pay(refund(), left - 1_000_000, job_name()),
    ],
    0,
  )
  validate_spend(params(), d, Run(None), ref(tx_b, 1), tx)
}

test run_final_untagged_treasury_does_not_count() fail {
  let d = JobDatum { ..job_datum(), owed: 950_000 }
  let tx = closing_tx(
    job_input(d, budget),
    [
      pay(treasury(), 1_000_000, "someone else"),
      pay(refund(), left - 1_000_000, job_name()),
    ],
    -1,
  )
  validate_spend(params(), d, Run(None), ref(tx_b, 1), tx)
}

/// Treasury dust: an owed cut under the minimum is forgiven, and no output
/// under the ledger minimum is ever needed.
test run_final_forgives_dust() {
  let tx = closing_tx(
    job_input(job_datum(), budget),
    [pay(refund(), left, job_name())],
    -1,
  )
  validate_spend(params(), job_datum(), Run(None), ref(tx_b, 1), tx)
}

test run_final_refund_is_owed_in_full() fail {
  let tx = closing_tx(
    job_input(job_datum(), budget),
    [pay(refund(), left - 1, job_name())],
    -1,
  )
  validate_spend(params(), job_datum(), Run(None), ref(tx_b, 1), tx)
}

/// Two closing jobs cannot share one refund output.
test run_two_closings_share_one_refund() fail {
  let second_target_ref = ref(tx_a, 3)
  let second_target = Input {
    ..target_input(),
    output_reference: second_target_ref,
  }
  let second_name = job_rules.job_name(ref(tx_b, 8))
  let second_datum = JobDatum {
    ..job_datum(),
    anchor: ByRef(second_target_ref),
  }
  let second = job_input_at(ref(tx_b, 2), second_name, second_datum, budget)
  let tx = tx_at(
    10_100,
    [target_input(), second_target, job_input(job_datum(), budget), second],
    [pay(refund(), left, job_name())],
    [
      spend(target_ref(), Claim),
      spend(second_target_ref, Claim),
      spend(ref(tx_b, 1), Run(None)),
      spend(ref(tx_b, 2), Run(None)),
    ],
  )
  let tx = Transaction {
    ..tx,
    mint: assets.from_asset(job_hash, job_name(), -1)
      |> assets.add(job_hash, second_name, -1),
  }
  and {
    validate_spend(params(), job_datum(), Run(None), ref(tx_b, 1), tx),
    validate_spend(params(), second_datum, Run(None), ref(tx_b, 2), tx),
  }
}

/// Budget exhaustion: when one more run could not be paid, the run closes
/// the job instead of leaving it stranded.
test run_low_budget_must_close() fail {
  // 3_000_000 - 450_000 = 2_550_000, minus 50_000 owed = 2_500_000, which is
  // fee + reserve: still fine. One lovelace less must close.
  let tx = run_tx(10_100, job_output(job_name(), next_datum(), 2_549_999))
  let tx = Transaction {
    ..tx,
    inputs: [target_input(), job_input(job_datum(), 2_999_999)],
  }
  run_ok(job_datum(), tx)
}

test run_low_budget_closes() {
  let tx = tx_at(
    10_100,
    [target_input(), job_input(job_datum(), 2_999_999)],
    [target_continuation(), pay(refund(), 2_549_999, job_name())],
    [spend(target_ref(), Claim), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(
    job_datum(),
    Transaction { ..tx, mint: assets.from_asset(job_hash, job_name(), -1) },
  )
}

test run_once_job_closes() {
  let d = JobDatum {
    ..job_datum(),
    anchor: ByToken { policy: target_hash, name: "proposal" },
    schedule: Once { due: 10_000 },
    actions: [1, 3],
  }
  let target = Input {
    ..target_input(),
    output: Output {
      ..target_input().output,
      value: assets.add(target_input().output.value, target_hash, "proposal", 1),
    },
  }
  let tx = tx_at(
    10_100,
    [target, job_input(d, budget)],
    [pay(refund(), left, job_name())],
    [spend(target_ref(), Recover), spend(ref(tx_b, 1), Run(None))],
  )
  validate_spend(
    params(),
    d,
    Run(None),
    ref(tx_b, 1),
    Transaction { ..tx, mint: assets.from_asset(job_hash, job_name(), -1) },
  )
}

// ------------------------------------------------------------------ turns

fn turns_tx(now: Int, signer: ByteArray) -> Transaction {
  let d = JobDatum { ..job_datum(), turns: Some(turns()) }
  let next = JobDatum { ..next_datum(), turns: Some(turns()) }
  let next = JobDatum {
    ..next,
    schedule: Recurring {
      next_due: advance(10_000, 1_000, now),
      interval: 1_000,
    },
  }
  let tx = tx_at(
    now,
    [target_input(), job_input(d, budget)],
    [target_continuation(), job_output(job_name(), next, left)],
    [spend(target_ref(), Claim), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  Transaction {
    ..tx,
    validity_range: interval.between(now, now + 300),
    reference_inputs: [roster_input()],
    extra_signatories: [signer],
  }
}

fn turns_ok(tx: Transaction) -> Bool {
  validate_spend(
    params(),
    JobDatum { ..job_datum(), turns: Some(turns()) },
    Run(Some(0)),
    ref(tx_b, 1),
    tx,
  )
}

// Due at 10_000: turn 10 of a two operator roster, so op_a is on turn.
test turns_on_turn_operator_runs() {
  turns_ok(turns_tx(10_100, op_a))
}

test turns_others_wait_for_grace() fail {
  turns_ok(turns_tx(10_100, op_b))
}

/// The operator on turn cannot run late and claim an on time "now": its run
/// must land before the grace window ends, or it can be slashed.
test turns_on_turn_run_must_land_inside_grace() fail {
  let tx = turns_tx(10_100, op_a)
  turns_ok(
    Transaction { ..tx, validity_range: interval.between(10_100, 10_501) },
  )
}

test turns_anyone_after_grace() {
  turns_ok(turns_tx(10_500, op_b))
}

// ------------------------------------------------------------ owner actions

test top_up() {
  let tx = tx_at(
    10_100,
    [job_input(job_datum(), budget)],
    [job_output(job_name(), job_datum(), budget + 1)],
    [],
  )
  validate_spend(params(), job_datum(), TopUp, ref(tx_b, 1), tx)
}

test top_up_cannot_change_the_datum() fail {
  let tx = tx_at(
    10_100,
    [job_input(job_datum(), budget)],
    [job_output(job_name(), JobDatum { ..job_datum(), fee: 1 }, budget + 1)],
    [],
  )
  validate_spend(params(), job_datum(), TopUp, ref(tx_b, 1), tx)
}

test sweep() {
  let d = JobDatum { ..job_datum(), owed: 1_000_000 }
  let tx = tx_at(
    10_100,
    [job_input(d, budget)],
    [
      job_output(job_name(), job_datum(), budget - 1_000_000),
      pay(treasury(), 1_000_000, job_name()),
    ],
    [],
  )
  validate_spend(params(), d, Sweep, ref(tx_b, 1), tx)
}

test sweep_dust_is_refused() fail {
  let d = JobDatum { ..job_datum(), owed: 999_999 }
  let tx = tx_at(
    10_100,
    [job_input(d, budget)],
    [
      job_output(job_name(), job_datum(), budget - 999_999),
      pay(treasury(), 999_999, job_name()),
    ],
    [],
  )
  validate_spend(params(), d, Sweep, ref(tx_b, 1), tx)
}

fn cancel_tx(signer: ByteArray) -> Transaction {
  let tx = tx_at(10_100, [job_input(job_datum(), budget)], [], [])
  Transaction {
    ..tx,
    extra_signatories: [signer],
    mint: assets.from_asset(job_hash, job_name(), -1),
  }
}

test cancel_by_owner() {
  validate_spend(
    params(),
    job_datum(),
    Cancel,
    ref(tx_b, 1),
    cancel_tx(owner_key),
  )
}

test cancel_by_stranger() fail {
  validate_spend(params(), job_datum(), Cancel, ref(tx_b, 1), cancel_tx(op_a))
}

// ------------------------------------------------------------------- mint

fn create_tx(
  minted: assets.Assets,
  out_lovelace: Int,
  d: JobDatum,
) -> Transaction {
  let seed = Input {
    output_reference: ref(tx_b, 7),
    output: Output {
      address: refund(),
      value: assets.from_lovelace(50_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
  let tx = tx_at(0, [seed], [job_output(job_name(), d, out_lovelace)], [])
  Transaction { ..tx, mint: minted }
}

fn create_ok(tx: Transaction) -> Bool {
  validate_mint(params(), Create(ref(tx_b, 7)), job_hash, tx)
}

test create() {
  create_ok(
    create_tx(assets.from_asset(job_hash, job_name(), 1), budget, job_datum()),
  )
}

test create_two_nfts() fail {
  create_ok(
    create_tx(
      assets.from_asset(job_hash, job_name(), 1)
        |> assets.add(job_hash, "spare", 1),
      budget,
      job_datum(),
    ),
  )
}

test create_without_the_seed() fail {
  let tx = create_tx(
    assets.from_asset(job_hash, job_name(), 1),
    budget,
    job_datum(),
  )
  create_ok(Transaction { ..tx, inputs: [] })
}

test create_underfunded() fail {
  create_ok(
    create_tx(
      assets.from_asset(job_hash, job_name(), 1),
      2_499_999,
      job_datum(),
    ),
  )
}

test create_with_owed() fail {
  create_ok(
    create_tx(
      assets.from_asset(job_hash, job_name(), 1),
      budget,
      JobDatum { ..job_datum(), owed: 1 },
    ),
  )
}

test create_zero_interval() fail {
  create_ok(
    create_tx(
      assets.from_asset(job_hash, job_name(), 1),
      budget,
      JobDatum {
        ..job_datum(),
        schedule: Recurring { next_due: 0, interval: 0 },
      },
    ),
  )
}

test burn_only() {
  let tx = tx_at(0, [], [], [])
  validate_mint(
    params(),
    Burn,
    job_hash,
    Transaction { ..tx, mint: assets.from_asset(job_hash, job_name(), -1) },
  )
}

test burn_cannot_mint() fail {
  let tx = tx_at(0, [], [], [])
  validate_mint(
    params(),
    Burn,
    job_hash,
    Transaction { ..tx, mint: assets.from_asset(job_hash, job_name(), 1) },
  )
}

/// A job created next to its target follows it by output index.
test run_follow_anchor() {
  let d = JobDatum { ..job_datum(), anchor: Follow(0) }
  let tx = tx_at(
    10_100,
    [target_input(), job_input_at(ref(tx_a, 1), job_name(), d, budget)],
    [target_continuation(), job_output(job_name(), next_datum(), left)],
    [spend(target_ref(), Claim), spend(ref(tx_a, 1), Run(Some(0)))],
  )
  validate_spend(params(), d, Run(Some(0)), ref(tx_a, 1), tx)
}

/// `Follow(0)` of a job made in another transaction names another output.
test run_follow_anchor_is_relative() fail {
  let d = JobDatum { ..job_datum(), anchor: Follow(0) }
  let tx = tx_at(
    10_100,
    [target_input(), job_input(d, budget)],
    [target_continuation(), job_output(job_name(), next_datum(), left)],
    [spend(target_ref(), Claim), spend(ref(tx_b, 1), Run(Some(0)))],
  )
  run_ok(d, tx)
}

/// Two jobs that both follow output 0 of different transactions are on
/// different targets, and may run together.
test run_two_follow_jobs_on_two_targets() {
  let d1 = JobDatum { ..job_datum(), anchor: Follow(0) }
  let second_name = job_rules.job_name(ref(tx_b, 8))
  let second_target = Input { ..target_input(), output_reference: ref(tx_b, 0) }
  let tx = tx_at(
    10_100,
    [
      target_input(),
      second_target,
      job_input_at(ref(tx_a, 1), job_name(), d1, budget),
      job_input_at(ref(tx_b, 2), second_name, d1, budget),
    ],
    [
      target_continuation(),
      target_continuation(),
      job_output(job_name(), next_datum(), left),
      job_output(
        second_name,
        JobDatum { ..next_datum(), anchor: Follow(1) },
        left,
      ),
    ],
    [
      spend(target_ref(), Claim),
      spend(ref(tx_b, 0), Claim),
      spend(ref(tx_a, 1), Run(Some(0))),
      spend(ref(tx_b, 2), Run(Some(1))),
    ],
  )
  and {
    validate_spend(params(), d1, Run(Some(0)), ref(tx_a, 1), tx),
    validate_spend(params(), d1, Run(Some(1)), ref(tx_b, 2), tx),
  }
}
