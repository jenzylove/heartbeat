# Heartbeat threat model

What Heartbeat protects, who might attack it, and what stops each attack.
Every "stopped by" points at a rule in [`spec/heartbeat.md`](../spec/heartbeat.md)
and a test that proves it. `just test` prints the on-chain attack table from
the test results.

## 1. What is at stake

| Asset | Held where | Who must never lose it |
| ----- | ---------- | ---------------------- |
| Job budget | the job UTxO | the owner, except for one fee per run actually done |
| Vested tokens and ada | the library vesting position | the recipient |
| DAO proposal state | the library proposal | the DAO: only its own rules may move it |
| Roster (who takes turns) | a library settings instance | owners in turns mode |
| Operator bond | the bond script | the operator, except for a proven missed turn |
| Protocol cut | owed in the job, then the treasury | the treasury |

Heartbeat never holds anyone's money outside these scripts. There is no pool,
no token of its own and no admin key over jobs. Bonds in turns mode follow the
roster, and the roster admin can change its penalty and owner share after the
apply delay; a slash reads the values live at that moment (known limit).

## 2. Who might attack

- **A greedy operator** wants more fee than earned: run early, run twice, keep
  the claimed money, claim a little at a time, take more than the fee.
- **A late operator** in turns mode wants to miss a turn without losing bond.
- **A rival operator** wants to slash an operator who was on time, or slash
  twice.
- **A stranger** wants to cancel or redirect someone else's job, or close the
  roster.
- **A careless or hostile owner** can set any datum on their own job. They
  can only hurt that job.
- **The roster admin** proposes roster changes.
- **The chain provider** (Koios, Blockfrost, Demeter) may be down or lie.

## 3. Threats and what stops them

### Job and fee

| Threat | Stopped by | Test |
| ------ | ---------- | ---- |
| Get paid without doing the job | the target must be spent in the same transaction with an allowed action | `run_needs_the_target_spent`, `run_needs_an_allowed_action` |
| Spend a look-alike UTxO at another script | `target_script` is checked | `run_rejects_a_copy_at_another_script` |
| Move another instance of the same contract | the anchor must match | `run_rejects_another_instance` |
| Two jobs paid by one target move | one Run per anchor in a transaction | `run_two_jobs_one_target` |
| Run before it is due, or twice in one period | now ≥ due, and `next_due` moves past now | `run_too_early` |
| A late run paid for every missed period | `next_due` jumps past now | `run_catch_up_must_skip_missed_periods` |
| A late run claims an old "now" to be paid period by period | the validity window is at most `run_window` (3 minutes) | `run_window_too_long`, `run_needs_an_upper_bound` |
| Take more than the fee | the continuation keeps at least `left` | `run_operator_takes_too_much`, `run_cannot_change_the_fee` |
| Skip the protocol cut | the cut is recorded as `owed` | `run_must_record_the_cut` |
| One refund or treasury output counted for two jobs | payments carry the job name as their datum | `run_two_closings_share_one_refund`, `run_final_untagged_treasury_does_not_count` |
| Leave a job stranded with too little to pay a run | a run that leaves less than `fee + reserve` closes the job and refunds | `run_low_budget_must_close` |
| Cancel someone else's job | the owner credential | `cancel_by_stranger` |

### Vesting

| Threat | Stopped by | Test |
| ------ | ---------- | ---- |
| Keep the claimed money | every released token goes to the recipient in outputs tagged with the forwarder | `payment_elsewhere_does_not_count`, `untagged_payment_does_not_count`, `tokens_moved_to_a_lookalike_do_not_count_as_kept` |
| Claim a little at a time | the claim takes all that has vested, for tokens and for ada | `partial_claim_must_take_all_that_vested`, `ada_partial_claim_is_refused` |
| Keep more than the fee cap | the recipient's lovelace covers the release minus `fee_cap` per run | `final_claim_with_run_over_fee_cap` |

### Turns and bonds

| Threat | Stopped by | Test |
| ------ | ---------- | ---- |
| Run another operator's turn inside the grace window | the operator on turn must sign | `turns_others_wait_for_grace` |
| Run late but claim an on time "now" to avoid a slash | inside grace, the run must land before due + grace | `turns_on_turn_run_must_land_inside_grace` |
| Slash an operator who was on time | now ≥ due + grace, and the bond's operator was on turn at due | `slash_inside_grace_is_refused`, `slash_wrong_operator` |
| Frame an operator: create a job only you can move, aimed at the roster, and slash for it | a slash counts only for a job NFT in the bond's `accepted` list, which only the operator changes | `slash_for_a_job_the_operator_never_accepted` |
| Change a bond's accepted jobs and take some of it | `Accept` needs the operator and keeps operator, `exit_at` and lovelace | `accept_needs_the_operator`, `accept_keeps_the_bond` |
| Exit two bonds into one output and skip the delay for one | no output continues two bonds | `exit_two_bonds_into_one_output` |
| Keep the remainder of a bond closed out by a slash | the remainder goes to the operator's key address | `slash_keeps_a_small_bond_remainder` |
| Slash without running the late job | the job is run in the same transaction | `slash_needs_the_job_run` |
| Keep the owner's share of a slash | the job's refund address gets its share, tagged with the bond | `slash_owner_share_is_paid` |
| Take more than the penalty | the bond continues with the rest | `slash_takes_no_more_than_the_penalty` |
| Slash twice for one late turn | one slash per job input, distinct continuations | `slash_twice_for_one_turn` |
| Leave just before a slash | `exit_delay` between Exit and Withdraw, and an exiting bond stays slashable | `exit_too_soon`, `withdraw_before_delay` |
| Move someone else's bond | the operator signs Exit and Withdraw | `exit_needs_the_operator` |

### Roster

| Threat | Stopped by | Test |
| ------ | ---------- | ---- |
| Close the roster through `auto_apply` | `auto_apply` refuses any burn outside the job policy | `burning_a_settings_nft_is_refused` |
| Change the roster at once | the library settings validator: propose, then apply after the delay | devnet: settings apply job |

## 4. Off chain

- **Keys.** The bot's mnemonic lives in `off-chain/.env.local`, which git
  ignores. The frontend never sees a key: the wallet (Lace or any CIP-30
  wallet) signs. A stolen bot key can spend that operator's own funds and
  exit its bond; it cannot touch jobs beyond the rules above.
- **Templates.** A job names the hash of the Tx3 template bots build from.
  The bot refuses any hash it does not know. The hash is not checked on
  chain, and does not need to be: a run built from any template must still
  pass every rule above.
- **Provider.** A provider that lies can make a bot build a transaction that
  fails. The bot evaluates every transaction before it submits, so a failed
  build costs nothing. A provider that is down stops that bot; any other
  operator, on any provider, can still run the job.
- **Racing bots.** When two bots run the same job, one transaction spends
  the job first and the other is refused by the ledger before any script
  runs, so the loser pays no fee.
- **Junk at the job address.** Anyone can send a UTxO to the job script
  address. Without a job NFT minted under the job policy it is not a job,
  and bots skip it.

## 5. What remains

These are accepted, and written down so nobody is surprised.

1. **Anyone may claim for the recipient.** The forwarder approves any claim
   that pays the recipient in full, with or without a job. This keeps the
   recipient able to claim if every bot stops. A claim made outside the job
   leaves that job pointing at a spent position: it can no longer run, and
   its owner cancels it to get the budget back. The attacker pays a
   transaction fee and gains nothing; the recipient still gets the money.
2. **A late operator who runs the job itself after grace is not slashed.**
   A slash happens in the late run, done by someone else. If the late
   operator wins that race, the owner still gets the run, only late, and
   the operator loses nothing. Rival operators earn the fee plus half the
   penalty by running first, so they watch for the grace window to end.
3. **The roster is read as it is now.** "Who was on turn at due" uses the
   roster in the transaction's reference input. A roster change applied
   between due and the run changes the answer. Roster changes wait for the
   apply delay, so this only affects runs that are already late.
4. **The roster admin chooses operators.** The admin of the roster's
   settings instance proposes changes, and anyone sees a change for the
   whole delay before it applies. Owners pick the roster for each job, and
   a job without turns needs no roster at all.
5. **An operator who exits leaves the roster with a gap.** After
   `exit_delay` the bond can be withdrawn. Turns that still name that
   operator have no bond behind them until the admin removes it. The
   network page shows each operator's bond.
6. **A run inside the window may claim a "now" up to 3 minutes old.** For a
   job with an interval under 3 minutes, a late operator could still be
   paid for one or two missed periods. The default interval for a pay me
   job is 2 minutes, and its schedule ends after its releases.
7. **The owner sets the datum.** A wrong fee, a short interval or a strange
   target only affects the owner's own job. The frontend builds jobs from
   checked forms.
8. **A recurring job that follows a moving position can be ended early.**
   A run may report that the target did not continue (`target_out` empty),
   which closes the job and refunds the rest of the budget to the owner. An
   operator gains one fee and the owner loses the schedule, not money; the
   owner creates the job again. Checking this on chain would need the job
   to know every target's continuation rule.
9. **A finished vesting position can be imitated.** After a position has
   fully vested, an operator could create an output at the vesting address
   with the same datum and keep running the job against it until the
   budget is spent. Budgets made in the app cover only the planned
   releases, so little is left to take.
10. **A bond can be locked already exiting.** A bond whose `exit_at` is set
    at lock can be withdrawn without waiting. The network page counts only
    bonds that are staying, and owners should do the same.
