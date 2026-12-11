//// The job validator: one script that mints job NFTs and guards job UTxOs.
//// The rules live in `heartbeat/job`. See `spec/heartbeat.md` §4.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address}
use cardano/transaction.{OutputReference, Transaction}
use heartbeat/job_rules.{Params, validate_mint, validate_spend}
use heartbeat/types.{JobDatum, JobMintRedeemer, JobRedeemer}

validator job(
  treasury: Address,
  cut_bps: Int,
  treasury_min: Int,
  reserve: Int,
) {
  spend(
    datum: Option<JobDatum>,
    redeemer: JobRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    validate_spend(
      Params { treasury, cut_bps, treasury_min, reserve },
      d,
      redeemer,
      own_ref,
      tx,
    )
  }

  mint(redeemer: JobMintRedeemer, own_policy: ScriptHash, tx: Transaction) {
    validate_mint(
      Params { treasury, cut_bps, treasury_min, reserve },
      redeemer,
      own_policy,
      tx,
    )
  }

  else(_) {
    fail
  }
}
