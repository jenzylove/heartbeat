//// `auto_apply` rules. See `validators/auto_apply.ak`.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/assets

/// True when every negative quantity in `mint` is under `job_policy`.
pub fn burns_only_jobs(mint: assets.Assets, job_policy: ScriptHash) -> Bool {
  list.all(
    assets.policies(mint),
    fn(policy) {
      policy == job_policy || list.all(
        dict.to_pairs(assets.tokens(mint, policy)),
        fn(Pair(_, q)) { q > 0 },
      )
    },
  )
}

