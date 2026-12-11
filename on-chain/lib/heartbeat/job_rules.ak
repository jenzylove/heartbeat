//// Job contract rules. A job is one UTxO holding a job NFT, a budget in
//// lovelace and a `JobDatum`. Operators earn `fee` for each run, and a run is
//// only valid when the target contract is spent with an allowed action in the
//// same transaction. See `spec/heartbeat.md` §4.

use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, blake2b_256}
use cardano/address.{Address}
use cardano/assets.{AssetName}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use contracts_library/authorization
use heartbeat/types.{
  Anchor, Burn, ByRef, ByToken, Cancel, Create, Follow, JobDatum,
  JobMintRedeemer, JobRedeemer, Once, Recurring, Run, Sweep, TopUp,
}
use heartbeat/utils.{
  advance, constr_index, due_of, input_at, is_script, now, on_turn, only_ada_and,
  paid_to, read_roster, resolve_anchor, spend_redeemer, unique_name, upper,
}

/// The longest validity window a run may have, in ms. The lower bound is the
/// on-chain "now", and the ledger only checks that it has passed, so without
/// an upper bound a late run could claim any earlier "now": an operator on
/// turn could hide a missed turn, and a late run could be paid for every
/// missed period. With this bound "now" is at most this far behind the real
/// time the transaction landed.
pub const run_window = 180_000

/// Deployment parameters, baked into the job script hash.
pub type Params {
  /// Where the protocol cut goes.
  treasury: Address,
  /// Protocol cut in basis points of each fee (1000 = 10%).
  cut_bps: Int,
  /// The owed cut is swept, or paid out on close, only from this amount up,
  /// so no output ever falls under the ledger's minimum.
  treasury_min: Int,
  /// Lovelace that must stay in a job beyond the next fee, so it can always
  /// pay one more run and then return at least this much to its owner.
  reserve: Int,
}

/// The job NFT name: blake2b-256 of the serialised seed reference. Same
/// derivation as the library's `token_name_from_ref`.
pub fn job_name(seed: OutputReference) -> AssetName {
  blake2b_256(builtin.serialise_data(seed))
}

/// The protocol cut of one fee.
pub fn cut_of(params: Params, fee: Int) -> Int {
  fee * params.cut_bps / 10000
}

/// A datum is well formed when nothing in it can make the job misbehave.
pub fn well_formed(d: JobDatum) -> Bool {
  let schedule_ok = when d.schedule is {
    Recurring { interval, .. } -> interval > 0
    Once { .. } -> True
  }
  let turns_ok = when d.turns is {
    Some(t) -> t.grace >= 0
    None -> True
  }
  and {
    d.fee >= 0,
    d.owed >= 0,
    d.actions != [],
    schedule_ok,
    turns_ok,
  }
}

// ------------------------------------------------------------------- mint

pub fn validate_mint(
  params: Params,
  redeemer: JobMintRedeemer,
  own_policy: ScriptHash,
  tx: Transaction,
) -> Bool {
  let minted = dict.to_pairs(assets.tokens(tx.mint, own_policy))
  when redeemer is {
    Create { seed } -> {
      let name = job_name(seed)
      // Exactly one job NFT, and the seed is spent, so the name is unique.
      expect [Pair(minted_name, 1)] = minted
      expect minted_name == name
      expect Some(_) = input_at(tx.inputs, seed)
      // The NFT lands in a job UTxO with a well formed starting datum.
      expect [job_out] = list.filter(
        tx.outputs,
        fn(o) { assets.quantity_of(o.value, own_policy, name) > 0 },
      )
      expect is_script(job_out.address, own_policy)
      expect only_ada_and(job_out.value, own_policy, name)
      expect job_out.reference_script == None
      expect InlineDatum(raw) = job_out.datum
      expect d: JobDatum = raw
      and {
        well_formed(d),
        d.owed == 0,
        assets.lovelace_of(job_out.value) >= d.fee + params.reserve,
      }
    }
    // Burning only. Every burn is checked by the spend of its job UTxO.
    Burn -> list.all(minted, fn(Pair(_, q)) { q < 0 })
  }
}

// ------------------------------------------------------------------ spend

/// The job input itself, with its NFT name and lovelace.
type Own {
  input: Input,
  hash: ScriptHash,
  name: AssetName,
  lovelace: Int,
}

fn own_of(tx: Transaction, own_ref: OutputReference) -> Own {
  expect Some(input) = input_at(tx.inputs, own_ref)
  expect address.Script(hash) = input.output.address.payment_credential
  expect Some(name) = unique_name(input.output.value, hash)
  Own { input, hash, name, lovelace: assets.lovelace_of(input.output.value) }
}

/// The one output carrying this job's NFT. It must sit at the same address,
/// hold only lovelace and the NFT, carry an inline datum and no script.
fn continuation(tx: Transaction, own: Own) -> (Output, JobDatum) {
  expect [out] = list.filter(
    tx.outputs,
    fn(o) { assets.quantity_of(o.value, own.hash, own.name) > 0 },
  )
  expect out.address == own.input.output.address
  expect only_ada_and(out.value, own.hash, own.name)
  expect out.reference_script == None
  expect InlineDatum(raw) = out.datum
  expect d: JobDatum = raw
  (out, d)
}

/// The job NFT is burned in this transaction.
fn burned(tx: Transaction, own: Own) -> Bool {
  assets.quantity_of(tx.mint, own.hash, own.name) == -1
}

/// The owed cut reaches the treasury, tagged with this job's name. Below
/// `treasury_min` it is forgiven rather than paid as dust.
fn treasury_settled(
  params: Params,
  tx: Transaction,
  own: Own,
  owed: Int,
) -> Bool {
  owed < params.treasury_min || paid_to(tx.outputs, params.treasury, own.name) >= owed
}

fn treasury_paid(params: Params, owed: Int) -> Int {
  if owed < params.treasury_min {
    0
  } else {
    owed
  }
}

/// Does `input` match a resolved anchor?
fn matches(input: Input, anchor: Anchor) -> Bool {
  when anchor is {
    ByToken { policy, name } ->
      assets.quantity_of(input.output.value, policy, name) == 1
    ByRef { ref } -> input.output_reference == ref
    Follow { .. } -> False
  }
}

/// No other job in this transaction is being run against the same anchor, so
/// one move of the target pays one job only.
fn anchor_not_shared(tx: Transaction, own: Own, anchor: Anchor) -> Bool {
  list.all(
    tx.inputs,
    fn(i) {
      if i.output_reference == own.input.output_reference || !is_script(
        i.output.address,
        own.hash,
      ) {
        True
      } else {
        when unique_name(i.output.value, own.hash) is {
          None -> True
          Some(_) ->
            when spend_redeemer(tx, i.output_reference) is {
              None -> True
              Some(r) ->
                if constr_index(r) != 0 {
                  True
                } else {
                  expect InlineDatum(raw) = i.output.datum
                  expect other: JobDatum = raw
                  resolve_anchor(other.anchor, i.output_reference) != anchor
                }
            }
        }
      }
    },
  )
}

pub fn validate_spend(
  params: Params,
  d: JobDatum,
  redeemer: JobRedeemer,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  let own = own_of(tx, own_ref)
  when redeemer is {
    Run { target_out } -> validate_run(params, d, target_out, own, tx)
    TopUp -> {
      let (out, next) = continuation(tx, own)
      next == d && assets.lovelace_of(out.value) > own.lovelace
    }
    Sweep -> {
      let (out, next) = continuation(tx, own)
      and {
        d.owed >= params.treasury_min,
        next == JobDatum { ..d, owed: 0 },
        assets.lovelace_of(out.value) >= own.lovelace - d.owed,
        paid_to(tx.outputs, params.treasury, own.name) >= d.owed,
      }
    }
    Cancel -> and {
        authorization.is_authorized(
          d.owner,
          tx.extra_signatories,
          tx.withdrawals,
        ),
        burned(tx, own),
        treasury_settled(params, tx, own, d.owed),
      }
  }
}

fn validate_run(
  params: Params,
  d: JobDatum,
  target_out: Option<Int>,
  own: Own,
  tx: Transaction,
) -> Bool {
  let now = now(tx)
  let until = upper(tx)
  let due = due_of(d.schedule)

  // 1. The job is due, and "now" is no older than `run_window`.
  expect now >= due
  expect until - now <= run_window

  // 2. Turns: before the grace window ends, only the operator on turn runs it.
  let turn_ok = when d.turns is {
    None -> True
    Some(turns) ->
      if now >= due + turns.grace {
        True
      } else {
        // The run must land before the grace window ends.
        let roster = read_roster(tx, turns)
        and {
          until <= due + turns.grace,
          list.has(tx.extra_signatories, on_turn(roster, due)),
        }
      }
  }
  expect turn_ok

  // 3. Pay on proof: the target instance is spent, by its own script, with an
  //    allowed action, in this same transaction.
  let anchor = resolve_anchor(d.anchor, own.input.output_reference)
  expect Some(target) = list.find(
    tx.inputs,
    fn(i) { is_script(i.output.address, d.target_script) && matches(i, anchor) },
  )
  expect Some(action) = spend_redeemer(tx, target.output_reference)
  expect list.has(d.actions, constr_index(action))

  // 4. One target move pays one job.
  expect anchor_not_shared(tx, own, anchor)

  // 5. Where the anchor goes next. A `ByRef` anchor follows the target's
  //    continuation, which must reproduce the target's address and datum.
  let next_anchor: Option<Anchor> = when anchor is {
    ByToken { .. } -> Some(anchor)
    _ ->
      when target_out is {
        None -> None
        Some(ix) -> {
          expect Some(o) = list.at(tx.outputs, ix)
          expect o.address == target.output.address
          expect o.datum == target.output.datum
          Some(Follow { out: ix })
        }
      }
  }

  // 6. Fee accounting. The operator takes `fee - cut`; the cut stays in the
  //    job as `owed` until it is swept.
  let cut = cut_of(params, d.fee)
  let owed = d.owed + cut
  let left = own.lovelace - ( d.fee - cut )
  let budget_after = left - owed

  let is_once = when d.schedule is {
    Once { .. } -> True
    Recurring { .. } -> False
  }
  let out_of_budget = budget_after < d.fee + params.reserve

  when next_anchor is {
    Some(next_anchor) ->
      if is_once || out_of_budget {
        close_after_run(params, d, own, tx, owed, left)
      } else {
        expect Recurring { next_due, interval } = d.schedule
        let (out, next) = continuation(tx, own)
        and {
          next == JobDatum {
            ..d,
            anchor: next_anchor,
            schedule: Recurring {
              next_due: advance(next_due, interval, now),
              interval,
            },
            owed,
          },
          assets.lovelace_of(out.value) >= left,
        }
      }
    // The target is finished: the job closes.
    None -> close_after_run(params, d, own, tx, owed, left)
  }
}

/// A run that closes the job: burn the NFT, settle the cut, and return the
/// rest of the budget to the refund address, tagged with the job's name.
fn close_after_run(
  params: Params,
  d: JobDatum,
  own: Own,
  tx: Transaction,
  owed: Int,
  left: Int,
) -> Bool {
  let to_treasury = treasury_paid(params, owed)
  and {
    burned(tx, own),
    treasury_settled(params, tx, own, owed),
    paid_to(tx.outputs, d.refund, own.name) >= left - to_treasury,
  }
}
