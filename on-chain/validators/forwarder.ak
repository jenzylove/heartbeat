//// The vesting forwarder validator. See `heartbeat/forwarder_rules`.

use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Credential, Script}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/withdraw_zero
use heartbeat/forwarder_rules.{Params, validate}

validator forwarder(
  recipient: Address,
  fee_cap: Int,
  vesting_hash: ScriptHash,
  job_hash: ScriptHash,
) {
  withdraw(_redeemer: Data, account: Credential, tx: Transaction) {
    expect Script(own) = account
    validate(Params { recipient, fee_cap, vesting_hash, job_hash }, own, tx)
  }

  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}
