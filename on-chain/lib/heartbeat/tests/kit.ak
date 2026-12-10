//// Shared fixtures for the Heartbeat unit tests.

use aiken/interval
use cardano/address.{Address, VerificationKey, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Redeemer, ScriptPurpose, Spend,
  Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use heartbeat/job_rules.{Params}
use heartbeat/types.{
  ByRef, JobDatum, Recurring, Roster, Turns,
}

pub const job_hash = #"10101010101010101010101010101010101010101010101010101010"

pub const target_hash =
  #"20202020202020202020202020202020202020202020202020202020"

pub const other_hash = #"30303030303030303030303030303030303030303030303030303030"

pub const roster_policy =
  #"40404040404040404040404040404040404040404040404040404040"

pub const roster_name = "roster"

pub const owner_key = #"50505050505050505050505050505050505050505050505050505050"

pub const op_a = #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const op_b = #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

pub const treasury_key =
  #"60606060606060606060606060606060606060606060606060606060"

pub const tx_a = #"aaaa000000000000000000000000000000000000000000000000000000000000"

pub const tx_b = #"bbbb000000000000000000000000000000000000000000000000000000000000"

pub const run_tx_id =
  #"cccc000000000000000000000000000000000000000000000000000000000000"

pub fn treasury() -> Address {
  from_verification_key(treasury_key)
}

pub fn refund() -> Address {
  from_verification_key(owner_key)
}

pub fn params() -> Params {
  Params {
    treasury: treasury(),
    cut_bps: 1000,
    treasury_min: 1_000_000,
    reserve: 2_000_000,
  }
}

pub fn ref(id: ByteArray, ix: Int) -> OutputReference {
  OutputReference { transaction_id: id, output_index: ix }
}

/// The vesting position a test job follows.
pub fn target_ref() -> OutputReference {
  ref(tx_a, 0)
}

pub fn target_datum() -> Data {
  let d: Data = "position"
  d
}

pub fn target_input() -> Input {
  Input {
    output_reference: target_ref(),
    output: Output {
      address: from_script(target_hash),
      value: assets.from_lovelace(5_000_000),
      datum: InlineDatum(target_datum()),
      reference_script: None,
    },
  }
}

pub fn target_continuation() -> Output {
  Output {
    address: from_script(target_hash),
    value: assets.from_lovelace(4_000_000),
    datum: InlineDatum(target_datum()),
    reference_script: None,
  }
}

/// A recurring job paying 500_000 every 1000 ms, due at 10_000.
pub fn job_datum() -> JobDatum {
  JobDatum {
    owner: VerificationKey(owner_key),
    refund: refund(),
    target_script: target_hash,
    anchor: ByRef(target_ref()),
    actions: [0],
    template: #"",
    schedule: Recurring { next_due: 10_000, interval: 1_000 },
    fee: 500_000,
    turns: None,
    owed: 0,
  }
}

pub fn job_name() -> ByteArray {
  job_rules.job_name(ref(tx_b, 7))
}

pub fn job_value(name: ByteArray, lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace) |> assets.add(job_hash, name, 1)
}

pub fn job_input_at(
  at: OutputReference,
  name: ByteArray,
  d: JobDatum,
  lovelace: Int,
) -> Input {
  Input {
    output_reference: at,
    output: Output {
      address: from_script(job_hash),
      value: job_value(name, lovelace),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

pub fn job_input(d: JobDatum, lovelace: Int) -> Input {
  job_input_at(ref(tx_b, 1), job_name(), d, lovelace)
}

pub fn job_output(name: ByteArray, d: JobDatum, lovelace: Int) -> Output {
  Output {
    address: from_script(job_hash),
    value: job_value(name, lovelace),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

pub fn pay(to: Address, lovelace: Int, tag: Data) -> Output {
  Output {
    address: to,
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

pub fn spend(r: OutputReference, redeemer: Data) -> Pair<ScriptPurpose, Redeemer> {
  Pair(Spend(r), redeemer)
}

pub fn tx_at(
  now: Int,
  inputs: List<Input>,
  outputs: List<Output>,
  redeemers: Pairs<ScriptPurpose, Redeemer>,
) -> Transaction {
  Transaction {
    ..placeholder,
    id: run_tx_id,
    inputs: inputs,
    outputs: outputs,
    redeemers: redeemers,
    validity_range: interval.between(now, now + 60_000),
  }
}

/// A roster of two operators taking 1000 ms turns.
pub fn roster() -> Roster {
  Roster {
    operators: [op_a, op_b],
    turn_length: 1000,
    penalty: 3_000_000,
    owner_share: 50,
  }
}

pub fn turns() -> Turns {
  Turns { roster_policy, roster_name, grace: 500 }
}

pub fn roster_input() -> Input {
  Input {
    output_reference: ref(tx_a, 9),
    output: Output {
      address: from_script(roster_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(roster_policy, roster_name, 1),
      datum: InlineDatum(
        SettingsDatum { current: roster(), next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}
