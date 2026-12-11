# Spike 4: who can run the DAO and settings steps

**Answer: anyone, for every step Heartbeat runs.** No step needs a member's
signature, so no work around was needed.

Read from the library source (`contracts_library/dao/proposal/spend.ak` and
`contracts_library/settings`):

| Step | What the library checks | Signature needed |
|---|---|---|
| DAO `AcceptDraft` | cosigning stake ≥ the accept threshold, before the draft ends | none |
| DAO `EndVotingStage` | the voting phase is over; votes reset to zero | none |
| DAO `EndProposal` | the tally phase is over; the declared winner matches the tally; NFT burned | none |
| Settings `Apply` | `next_apply` has passed; the instance's `apply_auth` approves | whatever `apply_auth` is |

Settings `Apply` is permissionless only if the instance's `apply_auth` lets
anyone apply. Heartbeat's `auto_apply` script does that: it approves any
transaction that burns no token outside the job policy, so a bot can apply
after the delay but nobody can use it to close the instance.

Two limits found:

- `TallyVotes` needs at least one vote, so a proposal nobody voted on goes
  straight from `EndVotingStage` to `EndProposal`. Heartbeat runs those two.
- `EndProposal` for a winner above the execute threshold must run the
  winner's effect script too. Heartbeat jobs only end proposals that execute
  nothing, for now.

Proof: `off-chain/src/library.devnet.test.ts` moves a proposal from draft to
ended with three paid jobs, and applies a roster change through
`auto_apply` once its delay has passed.
