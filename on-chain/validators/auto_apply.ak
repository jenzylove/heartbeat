//// `auto_apply`: the `apply_auth` credential of a roster (or any settings
//// instance a Heartbeat job applies). As a withdraw-0 script it lets anyone,
//// in practice a bot, authorize `Apply`; the settings validator itself still
//// checks that `next_apply` has passed. It refuses any transaction that burns
//// a token outside the job policy, so it can never authorize `Close`.
//// See `spec/heartbeat.md` §6.

use aiken/crypto.{ScriptHash}
use cardano/address.{Credential}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/withdraw_zero
use heartbeat/auto_apply_rules.{burns_only_jobs}

validator auto_apply(job_policy: ScriptHash) {
  withdraw(_redeemer: Data, _account: Credential, tx: Transaction) {
    burns_only_jobs(tx.mint, job_policy)
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}
