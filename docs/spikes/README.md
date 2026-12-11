# Spikes

Four questions from the build plan, answered before the contracts were
written. Each answer points at the code or test that settles it.

| # | Question | Answer |
|---|---|---|
| 1 | Can the bot build runs from Tx3? | Yes, from Heartbeat's own protocol, which pairs each library step with the job's Run. Proven on a Dolos devnet. See [tx3.md](tx3.md). |
| 2 | Does a withdraw zero script pass as the vesting beneficiary? | Yes. See [vesting-beneficiary.md](vesting-beneficiary.md). |
| 3 | How many vesting claims fit in one transaction? | Five by default, at about 0.27 to 0.35 ADA a claim against 0.45 to 0.49 alone, with scripts read from reference copies. See [grouping.md](grouping.md). |
| 4 | Can anyone run the DAO and settings steps, or do they need a member's signature? | Anyone, for the steps Heartbeat runs. See [permissionless-steps.md](permissionless-steps.md). |
