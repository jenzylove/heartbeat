//// Unit tests for the vesting forwarder (`spec/heartbeat.md` §5).

use cardano/address.{
  Address, Script, VerificationKey, from_script, from_verification_key,
}
use cardano/assets
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use heartbeat/forwarder_rules.{Params, ada_slack, validate}
use heartbeat/tests/kit.{
  job_datum, job_hash, job_input, owner_key, pay, ref, spend, tx_a, tx_at, tx_b,
}
use heartbeat/types.{ByRef, JobDatum, Run}

const fwd = #"f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0"

const vesting_hash = #"70707070707070707070707070707070707070707070707070707070"

const token = #"80808080808080808080808080808080808080808080808080808080"

type Act {
  Claim
  Cancel
}

fn recipient() -> Address {
  from_verification_key(owner_key)
}

fn params() -> Params {
  Params { recipient: recipient(), fee_cap: 300_000, vesting_hash, job_hash }
}

fn position() -> VestingDatum {
  VestingDatum {
    beneficiary: Script(fwd),
    locker: VerificationKey(owner_key),
    vesting: [VestedAsset { policy: token, name: "HB", total: 100 }],
    start_time: 0,
    end_time: 100_000,
    recovery_time: 200_000,
  }
}

fn vesting_input(tokens: Int) -> Input {
  Input {
    output_reference: ref(tx_a, 0),
    output: Output {
      address: from_script(vesting_hash),
      value: assets.from_lovelace(2_000_000) |> assets.add(token, "HB", tokens),
      datum: InlineDatum(position()),
      reference_script: None,
    },
  }
}

fn vesting_output(tokens: Int) -> Output {
  Output {
    address: from_script(vesting_hash),
    value: assets.from_lovelace(2_000_000) |> assets.add(token, "HB", tokens),
    datum: InlineDatum(position()),
    reference_script: None,
  }
}

fn to_recipient(lovelace: Int, tokens: Int, tag: Data) -> Output {
  let o = pay(recipient(), lovelace, tag)
  Output { ..o, value: assets.add(o.value, token, "HB", tokens) }
}

fn claim_tx(outputs: List<Output>) -> Transaction {
  tx_at(50_000, [vesting_input(100)], outputs, [spend(ref(tx_a, 0), Claim)])
}

test partial_claim_forwards_every_token() {
  validate(
    params(),
    fwd,
    claim_tx([vesting_output(50), to_recipient(1_200_000, 50, fwd)]),
  )
}

/// At 50_000 of a 0 to 100_000 schedule, half has vested: claiming less than
/// that is refused, so claims cannot be split to farm fees.
test partial_claim_must_take_all_that_vested() fail {
  validate(
    params(),
    fwd,
    claim_tx([vesting_output(61), to_recipient(1_200_000, 39, fwd)]),
  )
}

// An ada position: 100 ada vesting from 0 to 100_000.

fn ada_position() -> VestingDatum {
  VestingDatum {
    ..position(),
    vesting: [VestedAsset { policy: "", name: "", total: 100_000_000 }],
  }
}

fn ada_claim_tx(kept: Int, paid: Int) -> Transaction {
  let input = Input {
    output_reference: ref(tx_a, 0),
    output: Output {
      address: from_script(vesting_hash),
      value: assets.from_lovelace(100_000_000),
      datum: InlineDatum(ada_position()),
      reference_script: None,
    },
  }
  let cont = Output {
    address: from_script(vesting_hash),
    value: assets.from_lovelace(kept),
    datum: InlineDatum(ada_position()),
    reference_script: None,
  }
  tx_at(
    50_000,
    [input],
    [cont, pay(recipient(), paid, fwd)],
    [spend(ref(tx_a, 0), Claim)],
  )
}

test ada_claim_takes_all_that_vested() {
  validate(params(), fwd, ada_claim_tx(50_000_000, 50_000_000))
}

test ada_claim_may_keep_the_ledger_minimum() {
  validate(
    params(),
    fwd,
    ada_claim_tx(50_000_000 + ada_slack, 50_000_000 - ada_slack),
  )
}

/// Ada positions get the same rule as tokens: an operator cannot claim a
/// little each period and still be paid each time.
test ada_partial_claim_is_refused() fail {
  validate(
    params(),
    fwd,
    ada_claim_tx(50_000_000 + ada_slack + 1, 50_000_000 - ada_slack - 1),
  )
}

test partial_claim_short_by_one() fail {
  validate(
    params(),
    fwd,
    claim_tx([vesting_output(50), to_recipient(1_200_000, 49, fwd)]),
  )
}

test untagged_payment_does_not_count() fail {
  validate(
    params(),
    fwd,
    claim_tx([vesting_output(50), to_recipient(1_200_000, 50, "other")]),
  )
}

test payment_elsewhere_does_not_count() fail {
  let o = to_recipient(1_200_000, 50, fwd)
  validate(
    params(),
    fwd,
    claim_tx([vesting_output(50), Output { ..o, address: from_script(token) }]),
  )
}

/// A fake continuation cannot hide tokens: it must carry the position's
/// datum and stay at the vesting script, where the tokens stay vesting.
test tokens_moved_to_a_lookalike_do_not_count_as_kept() fail {
  let fake = Output { ..vesting_output(50), datum: InlineDatum("other") }
  validate(params(), fwd, claim_tx([fake, to_recipient(1_200_000, 50, fwd)]))
}

/// Final claim without a job run: all of the lovelace goes to the recipient.
test final_claim_without_run_pays_all_lovelace() fail {
  validate(params(), fwd, claim_tx([to_recipient(1_999_999, 100, fwd)]))
}

/// Final claim from a job run: the operator may keep up to `fee_cap`.
test final_claim_with_run_allows_fee_cap() {
  let d = JobDatum { ..job_datum(), anchor: ByRef(ref(tx_a, 0)) }
  let tx = tx_at(
    50_000,
    [vesting_input(100), job_input(d, 10_000_000)],
    [to_recipient(1_700_000, 100, fwd)],
    [spend(ref(tx_a, 0), Claim), spend(ref(tx_b, 1), Run(None))],
  )
  validate(params(), fwd, tx)
}

test final_claim_with_run_over_fee_cap() fail {
  let d = JobDatum { ..job_datum(), anchor: ByRef(ref(tx_a, 0)) }
  let tx = tx_at(
    50_000,
    [vesting_input(100), job_input(d, 10_000_000)],
    [to_recipient(1_699_999, 100, fwd)],
    [spend(ref(tx_a, 0), Claim), spend(ref(tx_b, 1), Run(None))],
  )
  validate(params(), fwd, tx)
}

test no_claim_no_approval() fail {
  validate(params(), fwd, tx_at(50_000, [], [], []))
}

test cancel_is_not_a_claim() fail {
  validate(
    params(),
    fwd,
    tx_at(50_000, [vesting_input(100)], [], [spend(ref(tx_a, 0), Cancel)]),
  )
}
