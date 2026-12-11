# Heartbeat

**Your contracts, on time, without servers.**

## The problem

Cardano contracts never act on their own. A vesting payout, a DAO moving to
its vote, a settings change after its delay: each one waits until somebody
sends a transaction.

Today every team runs its own bot for that, on its own server, with its own
keys, and someone on call when it stops. Hosted chain services are closing
(Blockfrost preprod on Dec 30, mainnet on Jan 31 2027), so many of those bots
need rebuilding anyway.

## The product

Heartbeat is one shared network of bots for the passive steps of IOG's
contracts library.

1. An owner locks a budget in a job: which contract, which action, how often,
   and the fee per run.
2. Any operator may run the job when it is due.
3. The job script pays the fee **only if the target contract moves in the
   same transaction**. No proof, no pay.
4. In turns mode, operators post a bond and take turns. A missed turn is
   slashed, and the owner gets half.

For a vesting schedule this means the recipient is paid on time, forever,
without signing again and without anyone running a server.

## Who pays, who earns

| Who | Pays | Gets |
| --- | ---- | ---- |
| Owner (a token team, a DAO, anyone with a schedule) | a fee per run, set by the owner, only for runs that happen | on time steps, no server, half of any slash |
| Operator | the network fee of each run, and a bond in turns mode | the fee minus the protocol cut, and half of any slash it makes |
| Protocol treasury | nothing | 10% of every fee |

## Unit economics, measured

Network fees read from real runs of `just bot showcase` on the local
devnet (preprod transactions replace these once deployed):

| Run | Network fee |
| --- | ----------- |
| One vesting claim alone | 0.510 ADA |
| Vesting claims grouped 5 to a transaction | 0.257 ADA a claim |
| Settings apply | 0.381 ADA |
| DAO stage change | 0.426 ADA |
| Late run that also slashes a bond | 0.603 ADA |

Grouping halves the cost of a vesting claim. That gap is the operator's
margin: an operator who groups earns more on the same fee than one who does
not.

**Example** (illustration, not a forecast): a fee of 0.5 ADA a claim.

- The operator keeps 0.45 ADA and pays 0.257 ADA in a grouped run:
  **0.193 ADA profit a claim**.
- The treasury gets 0.05 ADA a claim.
- A token team paying 1,000 holders monthly for a year runs 12,000 claims:
  6,000 ADA in fees, 600 ADA to the treasury, about 2,300 ADA profit shared
  by the operators, and no server for the team.

Owners set the fee. A fee below an operator's cost is simply not run, and
the owner sees why on the network page.

## Why it is safe to hand over

- The validator checks the work in the same transaction, so a bot cannot be
  paid for nothing.
- Vested tokens can only go to the recipient: an operator never holds them.
- A late run is paid once, not once per missed period.
- Every attack has a unit test, and `just test` prints the table.
- No admin key over jobs or bonds. No token of our own.

See `docs/THREAT_MODEL.md` and `docs/REVIEW.md`.

## Where it goes next

- More library steps as they appear (any contract whose step can be
  checked in the same transaction can become a job).
- More operators on the roster, chosen by owners per job.
- Price based triggers once an oracle fits.

## Team

jenzylove: [github.com/jenzylove](https://github.com/jenzylove)
