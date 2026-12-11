//// Bond rules. Each roster operator locks a bond. If a job in turns mode is
//// run late, the bond of the operator who was on turn is slashed in that same
//// run: part goes to the job owner, the rest to whoever did the late run.
//// See `spec/heartbeat.md` §7.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use heartbeat/types.{BondDatum, BondRedeemer, Exit, JobDatum, Slash, Withdraw}
use heartbeat/utils.{
  constr_index, due_of, input_at, is_script, now, on_turn, paid_to, read_roster,
  spend_redeemer, upper,
}

pub type Params {
  job_hash: ScriptHash,
  roster_policy: PolicyId,
  roster_name: AssetName,
  /// Milliseconds between `Exit` and `Withdraw`, so an operator cannot leave
  /// just before a late turn is noticed.
  exit_delay: Int,
  /// A bond left with less than this after a slash is closed out instead of
  /// continuing, so no output falls under the ledger minimum.
  bond_min: Int,
}

fn spent_with(tx: Transaction, ref: OutputReference, ix: Int) -> Bool {
  when spend_redeemer(tx, ref) is {
    Some(r) -> constr_index(r) == ix
    None -> False
  }
}

/// The penalty split: (to owner, total).
pub fn split(penalty: Int, owner_share: Int) -> (Int, Int) {
  (penalty * owner_share / 100, penalty)
}

pub fn validate(
  params: Params,
  d: BondDatum,
  redeemer: BondRedeemer,
  own_ref: OutputReference,
  tx: Transaction,
) -> Bool {
  expect Some(own) = input_at(tx.inputs, own_ref)
  when redeemer is {
    Slash { job_ref, out } -> {
      // The job turn being punished is run in this very transaction.
      expect Some(job_in) = input_at(tx.inputs, job_ref)
      expect is_script(job_in.output.address, params.job_hash)
      expect spent_with(tx, job_ref, 0)
      expect InlineDatum(raw) = job_in.output.datum
      expect job: JobDatum = raw
      expect Some(turns) = job.turns
      expect turns.roster_policy == params.roster_policy
      expect turns.roster_name == params.roster_name
      let due = due_of(job.schedule)
      // Late: the grace window had closed.
      expect now(tx) >= due + turns.grace
      let roster = read_roster(tx, turns)
      // This bond belongs to the operator who was on turn.
      expect on_turn(roster, due) == d.operator
      // One slash per late turn.
      expect only_slash_for(tx, own, job_ref, out)
      let (to_owner, penalty) = split(roster.penalty, roster.owner_share)
      let bond = assets.lovelace_of(own.output.value)
      let take = if penalty > bond {
        bond
      } else {
        penalty
      }
      let owner_cut = if take < penalty {
        take * roster.owner_share / 100
      } else {
        to_owner
      }
      and {
        paid_to(tx.outputs, job.refund, own_ref) >= owner_cut,
        continues(params, own, d, bond - take, out, tx),
      }
    }
    Exit { out: ix } -> {
      expect list.has(tx.extra_signatories, d.operator)
      expect Some(out) = list.at(tx.outputs, ix)
      expect out.address == own.output.address
      expect InlineDatum(raw) = out.datum
      expect next: BondDatum = raw
      expect Some(at) = next.exit_at
      and {
        next.operator == d.operator,
        at >= upper(tx) + params.exit_delay,
        assets.lovelace_of(out.value) >= assets.lovelace_of(own.output.value),
      }
    }
    Withdraw -> {
      expect Some(at) = d.exit_at
      list.has(tx.extra_signatories, d.operator) && now(tx) >= at
    }
  }
}

/// No other bond input in this transaction is slashed for the same job turn,
/// or names the same continuation output.
fn only_slash_for(
  tx: Transaction,
  own: Input,
  job_ref: OutputReference,
  out: Int,
) -> Bool {
  list.all(
    tx.inputs,
    fn(i) {
      if i.output_reference == own.output_reference || i.output.address != own.output.address {
        True
      } else {
        when spend_redeemer(tx, i.output_reference) is {
          Some(r) ->
            if r is Slash { job_ref: other, out: other_out }: BondRedeemer {
              other != job_ref && other_out != out
            } else if r is Exit { out: other_out }: BondRedeemer {
              other_out != out
            } else {
              True
            }
          None -> True
        }
      }
    },
  )
}

/// After a slash the bond continues at output `out`, same address and
/// datum, with at least `left` lovelace, unless `left` is under `bond_min`, in
/// which case it is closed out.
fn continues(
  params: Params,
  own: Input,
  d: BondDatum,
  left: Int,
  out: Int,
  tx: Transaction,
) -> Bool {
  if left < params.bond_min {
    True
  } else {
    expect Some(o) = list.at(tx.outputs, out)
    and {
      o.address == own.output.address,
      o.datum == InlineDatum(d),
      assets.lovelace_of(o.value) >= left,
    }
  }
}
