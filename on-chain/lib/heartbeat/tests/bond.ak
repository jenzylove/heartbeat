//// Unit tests for bonds and slashing (`spec/heartbeat.md` §7).

use aiken/interval
use cardano/address.{from_script}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use heartbeat/bond_rules.{Params, operator_address, validate}
use heartbeat/tests/kit.{
  job_datum, job_hash, job_input, job_name, op_a, op_b, pay, ref, refund,
  roster_input, roster_name, roster_policy, spend, turns, tx_at, tx_b,
}
use heartbeat/types.{
  Accept, BondDatum, Exit, JobDatum, Run, Slash, TopUp, Withdraw,
}

const bond_hash = #"90909090909090909090909090909090909090909090909090909090"

const bond_ref_tx =
  #"dddd000000000000000000000000000000000000000000000000000000000000"

fn params() -> Params {
  Params {
    job_hash,
    roster_policy,
    roster_name,
    exit_delay: 86_400_000,
    bond_min: 2_000_000,
  }
}

fn bond_input(ix: Int, operator: ByteArray, lovelace: Int) -> Input {
  Input {
    output_reference: ref(bond_ref_tx, ix),
    output: Output {
      address: from_script(bond_hash),
      value: assets.from_lovelace(lovelace),
      datum: InlineDatum(
        BondDatum { operator, exit_at: None, accepted: [job_name()] },
      ),
      reference_script: None,
    },
  }
}

fn bond_output(operator: ByteArray, lovelace: Int) -> Output {
  Output {
    address: from_script(bond_hash),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(
      BondDatum { operator, exit_at: None, accepted: [job_name()] },
    ),
    reference_script: None,
  }
}

fn turns_job() -> JobDatum {
  JobDatum { ..job_datum(), turns: Some(turns()) }
}

/// A late run at `now` that slashes the bond at index 0.
fn slash_tx(
  now: Int,
  bonds: List<Input>,
  outputs: List<Output>,
  job_redeemer: Data,
) -> Transaction {
  let tx = tx_at(
    now,
    [job_input(turns_job(), 10_000_000), ..bonds],
    outputs,
    [
      spend(ref(tx_b, 1), job_redeemer),
      spend(ref(bond_ref_tx, 0), Slash { job_ref: ref(tx_b, 1), out: 0 }),
    ],
  )
  Transaction { ..tx, reference_inputs: [roster_input()] }
}

fn slash_ok(tx: Transaction, operator: ByteArray) -> Bool {
  validate(
    params(),
    BondDatum { operator, exit_at: None, accepted: [job_name()] },
    Slash { job_ref: ref(tx_b, 1), out: 0 },
    ref(bond_ref_tx, 0),
    tx,
  )
}

// Due 10_000, grace 500, op_a on turn. Penalty 3 ADA, half to the owner.
test slash_late_operator() {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_a, 10_000_000)],
      [
        bond_output(op_a, 7_000_000),
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
    op_a,
  )
}

test slash_inside_grace_is_refused() fail {
  slash_ok(
    slash_tx(
      10_400,
      [bond_input(0, op_a, 10_000_000)],
      [
        bond_output(op_a, 7_000_000),
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
    op_a,
  )
}

test slash_wrong_operator() fail {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_b, 10_000_000)],
      [
        bond_output(op_b, 7_000_000),
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
    op_b,
  )
}

test slash_needs_the_job_run() fail {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_a, 10_000_000)],
      [
        bond_output(op_a, 7_000_000),
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      ],
      TopUp,
    ),
    op_a,
  )
}

test slash_owner_share_is_paid() fail {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_a, 10_000_000)],
      [
        bond_output(op_a, 7_000_000),
        pay(refund(), 1_499_999, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
    op_a,
  )
}

test slash_takes_no_more_than_the_penalty() fail {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_a, 10_000_000)],
      [
        bond_output(op_a, 6_999_999),
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
    op_a,
  )
}

/// Two bonds of the same operator cannot both be slashed for one late turn.
test slash_twice_for_one_turn() fail {
  let tx = slash_tx(
    10_600,
    [bond_input(0, op_a, 10_000_000), bond_input(1, op_a, 10_000_000)],
    [
      bond_output(op_a, 7_000_000),
      bond_output(op_a, 7_000_000),
      pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      pay(refund(), 1_500_000, ref(bond_ref_tx, 1)),
    ],
    Run(Some(0)),
  )
  let tx = Transaction {
    ..tx,
    redeemers: [
      spend(ref(tx_b, 1), Run(Some(0))),
      spend(ref(bond_ref_tx, 0), Slash { job_ref: ref(tx_b, 1), out: 0 }),
      spend(ref(bond_ref_tx, 1), Slash { job_ref: ref(tx_b, 1), out: 1 }),
    ],
  }
  slash_ok(tx, op_a)
}

/// A bond under `bond_min` after the slash is closed out, and what is left
/// goes back to its operator.
test slash_exhausts_a_small_bond() {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_a, 4_000_000)],
      [
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
        pay(operator_address(op_a), 1_000_000, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
    op_a,
  )
}

/// The slasher cannot keep the remainder of a closed out bond.
test slash_keeps_a_small_bond_remainder() fail {
  slash_ok(
    slash_tx(
      10_600,
      [bond_input(0, op_a, 4_000_000)],
      [pay(refund(), 1_500_000, ref(bond_ref_tx, 0))],
      Run(Some(0)),
    ),
    op_a,
  )
}

/// Framing: anyone can write a turns job, backdate it onto an operator's turn
/// and point it at a target only they can move. The bond is safe because the
/// operator never accepted that job.
test slash_for_a_job_the_operator_never_accepted() fail {
  let datum = BondDatum { operator: op_a, exit_at: None, accepted: [#"00"] }
  let bond = Input {
    ..bond_input(0, op_a, 10_000_000),
    output: Output {
      ..bond_input(0, op_a, 10_000_000).output,
      datum: InlineDatum(datum),
    },
  }
  validate(
    params(),
    datum,
    Slash { job_ref: ref(tx_b, 1), out: 0 },
    ref(bond_ref_tx, 0),
    slash_tx(
      10_600,
      [bond],
      [
        Output { ..bond_output(op_a, 7_000_000), datum: InlineDatum(datum) },
        pay(refund(), 1_500_000, ref(bond_ref_tx, 0)),
      ],
      Run(Some(0)),
    ),
  )
}

fn exit_tx(signer: ByteArray, exit_at: Int) -> Transaction {
  let tx = tx_at(
    1_000,
    [bond_input(0, op_a, 10_000_000)],
    [
      Output {
        ..bond_output(op_a, 10_000_000),
        datum: InlineDatum(
          BondDatum { operator: op_a, exit_at: Some(exit_at), accepted: [] },
        ),
      },
    ],
    [],
  )
  Transaction { ..tx, extra_signatories: [signer] }
}

fn exit_ok(tx: Transaction) -> Bool {
  validate(
    params(),
    BondDatum { operator: op_a, exit_at: None, accepted: [] },
    Exit { out: 0 },
    ref(bond_ref_tx, 0),
    tx,
  )
}

// The validity range of `tx_at(1_000, ..)` ends at 61_000.
test exit_starts_the_delay() {
  exit_ok(exit_tx(op_a, 61_000 + 86_400_000))
}

test exit_too_soon() fail {
  exit_ok(exit_tx(op_a, 61_000 + 86_399_999))
}

test exit_needs_the_operator() fail {
  exit_ok(exit_tx(op_b, 61_000 + 86_400_000))
}

fn withdraw_ok(now: Int) -> Bool {
  let tx = tx_at(now, [bond_input(0, op_a, 10_000_000)], [], [])
  validate(
    params(),
    BondDatum { operator: op_a, exit_at: Some(5_000), accepted: [] },
    Withdraw,
    ref(bond_ref_tx, 0),
    Transaction {
      ..tx,
      extra_signatories: [op_a],
      validity_range: interval.after(now),
    },
  )
}

test withdraw_after_delay() {
  withdraw_ok(5_000)
}

test withdraw_before_delay() fail {
  withdraw_ok(4_999)
}

/// Two bonds cannot exit into one output, which would let all but one leave
/// without the exit delay.
test exit_two_bonds_into_one_output() fail {
  let next = Output {
    ..bond_output(op_a, 10_000_000),
    datum: InlineDatum(
      BondDatum {
        operator: op_a,
        exit_at: Some(61_000 + 86_400_000),
        accepted: [],
      },
    ),
  }
  let tx = tx_at(
    1_000,
    [bond_input(0, op_a, 10_000_000), bond_input(1, op_a, 10_000_000)],
    [next],
    [
      spend(ref(bond_ref_tx, 0), Exit { out: 0 }),
      spend(ref(bond_ref_tx, 1), Exit { out: 0 }),
    ],
  )
  exit_ok(Transaction { ..tx, extra_signatories: [op_a] })
}

fn accept_ok(signer: ByteArray, keep: Int) -> Bool {
  let tx = tx_at(
    1_000,
    [bond_input(0, op_a, 10_000_000)],
    [
      Output {
        ..bond_output(op_a, keep),
        datum: InlineDatum(
          BondDatum {
            operator: op_a,
            exit_at: None,
            accepted: [job_name(), #"01"],
          },
        ),
      },
    ],
    [spend(ref(bond_ref_tx, 0), Accept { out: 0 })],
  )
  validate(
    params(),
    BondDatum { operator: op_a, exit_at: None, accepted: [job_name()] },
    Accept { out: 0 },
    ref(bond_ref_tx, 0),
    Transaction { ..tx, extra_signatories: [signer] },
  )
}

test accept_a_job() {
  accept_ok(op_a, 10_000_000)
}

test accept_needs_the_operator() fail {
  accept_ok(op_b, 10_000_000)
}

test accept_keeps_the_bond() fail {
  accept_ok(op_a, 9_999_999)
}
