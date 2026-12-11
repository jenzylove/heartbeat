//// Vesting forwarder rules. The forwarder is a withdraw-0 script named as
//// the beneficiary of a library vesting position. It lets anyone, in practice
//// a Heartbeat operator, claim on the beneficiary's behalf, as long as every
//// released token reaches the recipient. See `spec/heartbeat.md` §5.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Script}
use cardano/assets.{Assets}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/vesting/linear.{vested_quantity}
use contracts_library/vesting/types.{VestingDatum} as vesting
use heartbeat/types.{ByRef, JobDatum}
use heartbeat/utils.{
  constr_index, is_script, now, resolve_anchor, spend_redeemer, unique_name,
}

/// Lovelace a vesting continuation may hold beyond what is still unvested,
/// for the ledger's minimum on the last small remainder.
pub const ada_slack = 2_000_000

pub type Params {
  /// Who receives the released tokens.
  recipient: Address,
  /// Lovelace an operator may keep per run, to fund the recipient output.
  fee_cap: Int,
  /// The library linear vesting script.
  vesting_hash: ScriptHash,
  /// The Heartbeat job script.
  job_hash: ScriptHash,
}

/// Is `input` spent with the redeemer whose constructor index is `ix`?
fn spent_with(tx: Transaction, input: Input, ix: Int) -> Bool {
  when spend_redeemer(tx, input.output_reference) is {
    Some(r) -> constr_index(r) == ix
    None -> False
  }
}

/// Vesting inputs whose beneficiary is this forwarder, spent with `Claim`.
fn my_claims(params: Params, own: ScriptHash, tx: Transaction) -> List<Input> {
  list.filter(
    tx.inputs,
    fn(i) {
      if is_script(i.output.address, params.vesting_hash) {
        when i.output.datum is {
          InlineDatum(raw) ->
            if raw is d: VestingDatum {
              d.beneficiary == Script(own) && spent_with(tx, i, 0)
            } else {
              False
            }
          _ -> False
        }
      } else {
        False
      }
    },
  )
}

/// Sum of values.
fn total(values: List<Assets>) -> Assets {
  list.foldl(values, assets.zero, fn(v, acc) { assets.merge(acc, v) })
}

/// Job inputs run against one of `claims` in this transaction.
fn runs_for(params: Params, claims: List<Input>, tx: Transaction) -> Int {
  list.count(
    tx.inputs,
    fn(i) {
      if is_script(i.output.address, params.job_hash) && unique_name(
        i.output.value,
        params.job_hash,
      ) != None && spent_with(tx, i, 0) {
        expect InlineDatum(raw) = i.output.datum
        expect d: JobDatum = raw
        when resolve_anchor(d.anchor, i.output_reference) is {
          ByRef { ref } -> list.any(claims, fn(c) { c.output_reference == ref })
          _ -> False
        }
      } else {
        False
      }
    },
  )
}

pub fn validate(params: Params, own: ScriptHash, tx: Transaction) -> Bool {
  let claims = my_claims(params, own, tx)
  expect claims != []
  let datums = list.map(claims, fn(c) { c.output.datum })

  // Released = claimed inputs minus the vesting continuations that carry one
  // of their datums (the library makes every claim reproduce its datum).
  let claimed = total(list.map(claims, fn(c) { c.output.value }))
  let kept = total(
    list.filter_map(
      tx.outputs,
      fn(o) {
        if is_script(o.address, params.vesting_hash) && list.has(
          datums,
          o.datum,
        ) {
          Some(o.value)
        } else {
          None
        }
      },
    ),
  )
  let released = assets.merge(claimed, assets.negate(kept))

  // What the recipient gets, from outputs tagged with this forwarder's hash.
  let paid = total(
    list.filter_map(
      tx.outputs,
      fn(o: Output) {
        if o.address == params.recipient && o.datum == InlineDatum(own) {
          Some(o.value)
        } else {
          None
        }
      },
    ),
  )

  // Every claim takes all that has vested: no operator can farm fees by
  // claiming a little at a time. Vested ada may keep `ada_slack` more, as the
  // continuation must meet the ledger's minimum.
  let at = now(tx)
  let full = list.all(
    claims,
    fn(c) {
      expect InlineDatum(raw) = c.output.datum
      expect d: VestingDatum = raw
      let k = list.count(claims, fn(o) { o.output.datum == c.output.datum })
      let kept_here = total(
        list.filter_map(
          tx.outputs,
          fn(o) {
            if is_script(o.address, params.vesting_hash) && o.datum == c.output.datum {
              Some(o.value)
            } else {
              None
            }
          },
        ),
      )
      list.all(
        d.vesting,
        fn(a) {
          let unvested = a.total - vested_quantity(
            a.total,
            d.start_time,
            d.end_time,
            at,
          )
          if a.policy == "" {
            assets.lovelace_of(kept_here) <= k * ( unvested + ada_slack )
          } else {
            assets.quantity_of(kept_here, a.policy, a.name) <= k * unvested
          }
        },
      )
    },
  )

  let allowed_fee = params.fee_cap * runs_for(params, claims, tx)
  let tokens_ok = list.all(
    assets.flatten(assets.without_lovelace(released)),
    fn((p, n, q)) { q <= 0 || assets.quantity_of(paid, p, n) >= q },
  )
  let lovelace_ok = assets.lovelace_of(paid) >= assets.lovelace_of(released) - allowed_fee
  full && tokens_ok && lovelace_ok
}
