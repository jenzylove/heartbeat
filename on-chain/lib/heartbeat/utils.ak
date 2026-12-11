//// Small helpers shared by the Heartbeat validators.

use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction,
}
use contracts_library/settings/utils as settings_utils
use heartbeat/types.{
  Anchor, ByRef, Follow, Once, Recurring, Roster, Schedule, Turns,
}

/// "Now" as scripts see it: the finite lower bound of the validity range.
/// Fails without one.
pub fn now(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.lower_bound.bound_type
  t
}

/// The finite upper bound of the validity range. Fails without one.
pub fn upper(tx: Transaction) -> Int {
  expect Finite(t) = tx.validity_range.upper_bound.bound_type
  t
}

/// The time a schedule is due.
pub fn due_of(schedule: Schedule) -> Int {
  when schedule is {
    Recurring { next_due, .. } -> next_due
    Once { due } -> due
  }
}

/// Move a recurring schedule to its first due time strictly after `now`. A
/// run that catches up on missed periods still advances past all of them, so
/// one run is paid once.
pub fn advance(next_due: Int, interval: Int, now: Int) -> Int {
  if now < next_due {
    next_due
  } else {
    next_due + ( ( now - next_due ) / interval + 1 ) * interval
  }
}

/// The constructor index of a redeemer.
pub fn constr_index(data: Data) -> Int {
  builtin.fst_pair(builtin.un_constr_data(data))
}

/// The constructor index of the redeemer used to spend `ref`, if it is spent
/// by a script in this transaction.
pub fn spend_action(tx: Transaction, ref: OutputReference) -> Option<Int> {
  when pairs.get_first(tx.redeemers, Spend(ref)) is {
    Some(r) -> Some(constr_index(r))
    None -> None
  }
}

/// The redeemer data used to spend `ref`, if any.
pub fn spend_redeemer(tx: Transaction, ref: OutputReference) -> Option<Data> {
  pairs.get_first(tx.redeemers, Spend(ref))
}

/// Is this address locked by `hash`?
pub fn is_script(address: Address, hash: ByteArray) -> Bool {
  address.payment_credential == Script(hash)
}

/// The single token name held under `policy`, if the value holds exactly one
/// token of quantity 1 under it.
pub fn unique_name(value: assets.Assets, policy: PolicyId) -> Option<AssetName> {
  when dict.to_pairs(assets.tokens(value, policy)) is {
    [Pair(name, 1)] -> Some(name)
    _ -> None
  }
}

/// Does the value hold only lovelace and exactly one `(policy, name)`?
pub fn only_ada_and(
  value: assets.Assets,
  policy: PolicyId,
  name: AssetName,
) -> Bool {
  when assets.flatten(assets.without_lovelace(value)) is {
    [(p, n, 1)] -> p == policy && n == name
    _ -> False
  }
}

/// Total lovelace paid to `address` by outputs carrying the inline datum
/// `tag`. Tags make each payment belong to one job or bond, so one output can
/// never count for two of them.
pub fn paid_to(outputs: List<Output>, address: Address, tag: Data) -> Int {
  list.foldl(
    outputs,
    0,
    fn(o, acc) {
      if o.address == address && o.datum == InlineDatum(tag) {
        acc + assets.lovelace_of(o.value)
      } else {
        acc
      }
    },
  )
}

/// The roster read from its settings instance, given as a reference input.
pub fn read_roster(tx: Transaction, turns: Turns) -> Roster {
  let settings = settings_utils.get_settings_datum(
    tx,
    turns.roster_policy,
    turns.roster_name,
  )
  expect roster: Roster = settings.current
  roster
}

/// The operator on turn at time `at`.
pub fn on_turn(roster: Roster, at: Int) -> VerificationKeyHash {
  expect roster.turn_length > 0
  let count = list.length(roster.operators)
  expect count > 0
  expect Some(operator) = list.at(
    roster.operators,
    at / roster.turn_length % count,
  )
  operator
}

/// Find an input by its output reference.
pub fn input_at(inputs: List<Input>, ref: OutputReference) -> Option<Input> {
  list.find(inputs, fn(i) { i.output_reference == ref })
}

/// The anchor of the job UTxO at `job_ref`, with a `Follow` anchor turned into
/// the concrete output it names.
pub fn resolve_anchor(anchor: Anchor, job_ref: OutputReference) -> Anchor {
  when anchor is {
    Follow { out } ->
      ByRef(
        OutputReference {
          transaction_id: job_ref.transaction_id,
          output_index: out,
        },
      )
    _ -> anchor
  }
}
