//// Heartbeat on-chain types. See `spec/heartbeat.md` for the rules that use them.

use aiken/crypto.{ScriptHash, VerificationKeyHash}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

/// How a job finds the one contract instance it is paid to move.
pub type Anchor {
  /// The target UTxO holds this NFT (a settings instance, a DAO proposal).
  ByToken { policy: PolicyId, name: AssetName }
  /// The target UTxO is exactly this output.
  ByRef { ref: OutputReference }
  /// The target UTxO is output `out` of the transaction that produced this
  /// job UTxO. A run moves the anchor here, onto the target's continuation,
  /// so the job follows one vesting position and never a copy of it. (A
  /// datum cannot name its own transaction's id, hence the relative form.)
  Follow { out: Int }
}

/// When a job is due.
pub type Schedule {
  /// Due every `interval` milliseconds, starting at `next_due`.
  Recurring { next_due: Int, interval: Int }
  /// Due once at `due`. The job closes after its run.
  Once { due: Int }
}

/// Turns mode: operators take turns from a roster kept in a library settings
/// instance. Before `due + grace` only the operator on turn may run the job.
pub type Turns {
  roster_policy: PolicyId,
  roster_name: AssetName,
  grace: Int,
}

/// The value of the roster settings instance (`SettingsDatum.current`).
pub type Roster {
  /// Bonded operators, in turn order.
  operators: List<VerificationKeyHash>,
  /// Length of one turn in milliseconds.
  turn_length: Int,
  /// Lovelace taken from a late operator's bond per missed turn.
  penalty: Int,
  /// Percent of the penalty that goes to the job owner. The rest goes to the
  /// operator who did the late run.
  owner_share: Int,
}

pub type JobDatum {
  /// Who may cancel the job and take back its budget.
  owner: Credential,
  /// Where the budget goes when the job closes by itself.
  refund: Address,
  /// Payment script of the target contract.
  target_script: ScriptHash,
  /// Which instance of the target contract.
  anchor: Anchor,
  /// Allowed redeemer constructor indexes on the target spend.
  actions: List<Int>,
  /// blake2b-256 of the Tx3 transaction template the bot builds from.
  template: ByteArray,
  schedule: Schedule,
  /// Lovelace paid per run, before the protocol cut.
  fee: Int,
  turns: Option<Turns>,
  /// Protocol cut held in this UTxO and not yet swept to the treasury.
  owed: Int,
}

pub type JobRedeemer {
  /// Do the job. `target_out` is the output index of the target's
  /// continuation, needed for `ByRef` anchors when the target continues.
  Run { target_out: Option<Int> }
  /// Anyone adds lovelace. Nothing else changes.
  TopUp
  /// Anyone moves the owed cut to the treasury once it is large enough.
  Sweep
  /// The owner closes the job.
  Cancel
}

pub type JobMintRedeemer {
  Create { seed: OutputReference }
  Burn
}

pub type BondDatum {
  operator: VerificationKeyHash,
  /// Set by `Exit`: the time from which the operator may withdraw.
  exit_at: Option<Int>,
  /// Names of the turns jobs this operator has accepted. A bond can be
  /// slashed only for a job named here, so nobody can make an operator liable
  /// for a job it never agreed to run.
  accepted: List<AssetName>,
}

pub type BondRedeemer {
  /// Take the penalty from a bond whose operator missed the turn of the job
  /// spent at `job_ref`. `out` is the index of the bond's continuation.
  Slash { job_ref: OutputReference, out: Int }
  /// Start leaving. `out` is the index of the bond's continuation.
  Exit { out: Int }
  Withdraw
  /// The operator changes the list of jobs it has accepted. `out` is the
  /// index of the bond's continuation.
  Accept { out: Int }
}
