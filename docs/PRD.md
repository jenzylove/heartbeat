# Heartbeat: product requirements

## 1. Problem

Cardano contracts cannot act on their own. Every payout, closing and update needs someone to send a transaction. Today each protocol runs its own bot and server for that.

- **No shared network on Cardano.** Each protocol runs its own bots and servers.
- **Hosted infrastructure is closing.** Blockfrost announced its closure on Dec 1 2026 (preprod Dec 30, mainnet Jan 31 2027). TapTools is winding down.
- **IOG's ContractsLibrary has passive steps that need someone to act:**
  - vesting claims;
  - DAO accept, freeze and end;
  - applying settings after the delay.

## 2. Users and front door

**Users:**
- **Job owners:** project teams, DAOs, and anyone with a vesting schedule.
- **Bot operators:** anyone who runs the Heartbeat bot for fees. We run the first ones.

**Front door:** the landing screen says "Your contracts, on time, without servers". It has two buttons:
- **"Pay me every 2 minutes"** runs a live vesting job for the visitor's own wallet.
- **"See the network"** opens the public page of jobs and runs.

## 3. Scope (all of it ships)

**On chain (Aiken, Plutus V3):**

1. **Job NFT policy and job validator.**
   - **Datum:** owner credential, target script hash, required action (redeemer constructor), Tx3 template hash, next due time, interval, grace window, fee per run.
   - **Run:** the validity lower bound is at or after next due. The target script runs in the same transaction with the required action. The continuation has next due advanced by exactly one interval (repeated if behind). The budget drops by exactly the fee. The fee goes to the address in the redeemer, minus a 10% protocol cut to the treasury address. In turns mode, the signer is the operator on turn, or the grace window has passed.
   - **TopUp:** anyone adds ADA. Nothing else changes.
   - **Cancel:** the owner credential is satisfied. The NFT is burned and the budget is returned.
2. **Vesting forwarder.** A withdraw zero script used as the vesting beneficiary, with the recipient and fee cap as parameters. It approves a claim only if:
   - the full vested amount is claimed;
   - everything except the bot fee goes to the recipient;
   - the bot fee is at or under the cap.
3. **Operator bond validator.** An operator locks a deposit. It can be slashed only in a Run transaction where:
   - the run is later than next due plus grace;
   - the bond's operator was on turn at next due, read from the roster settings by reference input.

   A fixed share goes to the job owner. The operator can withdraw after an exit delay.
4. **Roster.** A library settings instance holding the operator list, turn length and penalty share. Changes go through propose and delayed apply.

**Library jobs supported on day one:**
- vesting Claim through the forwarder;
- DAO accept draft, freeze to tally, and EndProposal;
- settings Apply after the delay.

**Off chain:**
- **Bot:** watches jobs, loads each job's Tx3 template, builds and submits runs, and groups due vesting jobs into one transaction. It respects turns.
- **Frontend:** Lace wallet, Demeter or Blockfrost or Koios provider, started with `just frontend`. Screens:
  - create a job;
  - pay me every 2 minutes;
  - my jobs;
  - public network page;
  - cheat test.
- **Hosting:** a hosted bot on preprod running around the clock. Judges can also run their own with `just bot`.

**Cut, with reasons:**
- Price triggers: they need an oracle, and no oracle fits the window.
- Subscriptions from the library smart wallet: every spend needs a member key signature, so a bot cannot pull.
- Our own token: no need.

## 4. Judging criteria

- **Technical execution:**
  - small validators with clear invariants;
  - grouped runs;
  - Tx3 driven bot;
  - unit tests on and off chain;
  - end to end runs on devnet and preprod.
- **Innovation and real world use:**
  - a shared automation network for Cardano;
  - pay on proof checked inside the same transaction;
  - self paying vesting;
  - deposits that back on time service.
- **Completion:** every must have below is ticked from the live repo, plus a hosted bot.
- **Security:** threat model, attack table, internal review document, invariant tests on fee and budget accounting.
- **Tools used correctly:**
  - cardano-init scaffold;
  - ContractsLibrary vesting, DAO and settings used as designed, including the pluggable beneficiary;
  - Tx3 templates;
  - Demeter;
  - Lace.

## 5. Claims and proof

| Claim | Proof |
|---|---|
| A bot is paid only when the job happened | Attack table rows in `just test`, plus a cheat test on preprod |
| Vested money only reaches the recipient | Forwarder tests, plus preprod transactions |
| One paid run per period | Attack test "run twice in one period" |
| Grouped runs cut cost per job | Fees read from real preprod transactions, single against grouped |
| Late bots pay the owner | Bond slash test on devnet, plus one live slash on preprod |
| Roster changes wait for the delay | Settings delay test |
| Jobs run from Tx3 files | The bot source loads the library's .tx3 files, and the run transactions are linked |

## 6. What it does not do

- No price based triggers.
- No custody of user funds.
- No guarantee beyond the deposit: a late bot pays only its deposit share.
- The demo money is test ADA on preprod.

## 7. Sponsor checklist (becomes docs/SUBMISSION_CHECKLIST.md)

1. The first commit is the untouched cardano-init project, and the product uses ContractsLibrary.
2. `just build` and `just test` pass, including the devnet end to end test and our own validator tests.
3. The validators are on preprod, with script addresses and policy IDs in the README.
4. The frontend starts with one command (`just frontend`) on preprod, with an `.env.example` and the judge's own Blockfrost, Koios or Demeter key.
5. A pitch showing profitability, as a PDF in the repo if we are not shortlisted.
6. Unit tests on chain and off chain (kickoff call).
7. End to end on preprod (kickoff call).
8. Lace wallet support (kickoff call).
9. Demeter as provider (kickoff call).
10. The README names the team and gives an overview.

## 8. Acceptance tests (the scorecard at the end)

- A1. `just build` and `just test` pass on a clean clone.
- A2. Every attack table row fails as expected, and the table is printed by `just test`.
- A3. On preprod, a judge wallet receives at least 3 releases from a 2 minute job without signing again.
- A4. The cheat test is refused on preprod, with a plain reason shown.
- A5. A grouped run of at least 5 vesting jobs lands on preprod, and its cost per job is shown.
- A6. A DAO proposal on preprod is moved to Voting, frozen and ended by bots.
- A7. A settings change on preprod is applied by a bot after the delay.
- A8. A missed turn on preprod slashes the late bot, and the owner receives the share.
- A9. `just frontend` starts with only `.env` keys filled in.
- A10. The public page shows live jobs, runs, lateness and refusals.
