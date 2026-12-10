//// Unit tests for `auto_apply` (`spec/heartbeat.md` §6).

use cardano/assets
use heartbeat/auto_apply_rules.{burns_only_jobs}
use heartbeat/tests/kit.{job_hash, roster_name, roster_policy}

test minting_anything_is_fine() {
  burns_only_jobs(assets.from_asset(roster_policy, roster_name, 1), job_hash)
}

test burning_jobs_is_fine() {
  burns_only_jobs(assets.from_asset(job_hash, "job", -1), job_hash)
}

test burning_a_settings_nft_is_refused() {
  !burns_only_jobs(assets.from_asset(roster_policy, roster_name, -1), job_hash)
}

test nothing_minted_is_fine() {
  burns_only_jobs(assets.zero, job_hash)
}
