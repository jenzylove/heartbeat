# Internal review

An internal security review of the Heartbeat validators, done before the
preprod deployment. It is not an external audit.

## Scope

| File | Lines | What it does |
| ---- | ----- | ------------ |
| `on-chain/lib/heartbeat/job_rules.ak` | about 360 | job NFT policy; Run, TopUp, Sweep, Cancel |
| `on-chain/lib/heartbeat/forwarder_rules.ak` | about 180 | vesting beneficiary that forwards every claim |
| `on-chain/lib/heartbeat/bond_rules.ak` | about 160 | operator bonds: Slash, Exit, Withdraw |
| `on-chain/lib/heartbeat/auto_apply_rules.ak` | about 20 | lets bots apply a roster change, never close the roster |
| `on-chain/lib/heartbeat/utils.ak`, `types.ak` | about 240 | shared helpers and types |

Library contracts (vesting, DAO, settings) are used unchanged from IOG's
contracts library and were not reviewed here.

## Method

1. Read each validator line by line against `spec/heartbeat.md`, and noted
   every place the code and the spec disagree.
2. For each rule, asked what an operator, owner, rival operator or stranger
   could do if the rule were missing, and checked a unit test fails the
   attack. The attack table (`on-chain/attacks.tsv`) lists the tests, and
   `just test` fails if any of them is missing or passes when it should fail.
3. Looked for double satisfaction: every payment the scripts count carries a
   tag (the job name, the bond's output reference, or the forwarder hash),
   so one output cannot satisfy two scripts.
4. Ran every path on a local devnet against the real library scripts:
   `just test` and `just bot showcase`.

## Findings

| # | Finding | Severity | Status |
| - | ------- | -------- | ------ |
| 1 | **"Now" could be backdated.** Scripts read "now" from the validity lower bound, and the ledger only checks that it has passed. With no upper bound, an operator on turn could run hours late with a lower bound inside the grace window and never be slashed, and a late run could claim an old "now" to be paid once per missed period. | High | Fixed: a run's validity window is at most `run_window` (3 minutes), and inside grace it must close by due + grace. Tests `run_window_too_long`, `run_needs_an_upper_bound`, `turns_on_turn_run_must_land_inside_grace`. |
| 2 | **Ada vesting could be claimed a little at a time.** The forwarder's "claim all that vested" rule skipped ada, so for an ada position an operator could release a few lovelace each period and still be paid. | Medium | Fixed: ada gets the same rule, with 2 ada of slack for the ledger's minimum. Tests `ada_partial_claim_is_refused`, `ada_claim_may_keep_the_ledger_minimum`. |
| 3 | Anyone may claim a vesting position for its recipient without a job, which leaves the job pointing at a spent position. | Low | Accepted: the recipient is always paid in full, and the owner cancels the job to get the budget back. Requiring a job run would lock the recipient out if every bot stopped. Threat model §5.1. |
| 4 | A late operator who runs the job itself after grace is not slashed. | Low | Accepted: the owner still gets the run, and rival bots are paid to run first. Threat model §5.2. |
| 5 | "On turn at due" is read from the roster as it is at run time. | Low | Accepted: roster changes wait for the apply delay. Threat model §5.3. |
| 6 | The job template hash is not checked on chain. | Info | By design: it only tells bots which Tx3 template to build from, and every run must pass the on-chain rules whatever built it. |
| 7 | `Sweep` and `TopUp` need no signature. | Info | By design: Sweep only moves the owed cut to the treasury, and TopUp only adds lovelace. |

Findings 1 and 2 were found in this review and fixed before any
deployment, so no deployed script has either hole.

## Checks that passed

- Every job payment is the drop in the job's lovelace, never an output to
  the operator, so no "paid to the operator" check exists to be satisfied
  twice.
- The job NFT name comes from a spent output reference, so it is unique, and
  Create mints exactly one token into a well formed job.
- A closing run always burns the NFT, so a closed job cannot be run again.
- The bond's slash reads the job's own datum from the input being run, and
  the job validator checks that run, so the two scripts agree on due and
  grace.
- `auto_apply` cannot be used to burn the roster NFT, and its publish
  handler only registers its own stake credential.
- No validator has an admin key or an upgrade path.

## Test counts

- On chain: 183 Aiken checks (unit tests and property tests), including
  every row of the attack table.
- Off chain: unit tests for data encoding and template hashes, devnet end to
  end tests for jobs, vesting, the library jobs, the bot, bonds and Tx3
  runs, and the frontend's transaction flows.
