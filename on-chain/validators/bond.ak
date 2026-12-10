//// The bond validator. See `heartbeat/bond_rules`.

use aiken/crypto.{ScriptHash}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use heartbeat/bond_rules.{Params, validate}
use heartbeat/types.{BondDatum, BondRedeemer}

validator bond(
  job_hash: ScriptHash,
  roster_policy: PolicyId,
  roster_name: AssetName,
  exit_delay: Int,
  bond_min: Int,
) {
  spend(
    datum: Option<BondDatum>,
    redeemer: BondRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    validate(
      Params { job_hash, roster_policy, roster_name, exit_delay, bond_min },
      d,
      redeemer,
      own_ref,
      tx,
    )
  }

  else(_) {
    fail
  }
}
