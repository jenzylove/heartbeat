# Heartbeat build plan

Deadline: Dec 13, 18:00 UTC. Each phase is one commit, pushed when its check passes.

| # | Phase | What gets built | Done when | Target (UTC) |
|---|---|---|---|---|
| 0 | Setup | ContractsLibrary dependency, docs, checklist, yaci port moved off 8080 | `just build` and `just test` are green | Dec 10 |
| 1 | Spikes | Three questions answered (below) | A note for each in `docs/spikes/` | Dec 11 AM |
| 2 | Job contract | Job NFT, job validator: Run, TopUp, Cancel | Aiken tests for every rule and every fee attack | Dec 11 |
| 3 | Library jobs | Vesting forwarder; DAO accept, freeze, end; settings apply | Devnet: a vesting job pays 3 times, a DAO proposal goes from draft to ended, a settings change is applied | Dec 11 PM |
| 4 | Bot | Watches jobs, builds runs from Tx3, groups claims | Off chain tests pass; a grouped run lands on devnet | Dec 12 AM |
| 5 | Preprod | All validators deployed, bot hosted | Preprod end to end script passes; addresses in the README | Dec 12 midday |
| 6 | Bonds and turns | Bond validator, turn check, late penalty | A slash test on devnet and one live slash on preprod | Dec 12 PM |
| 7 | Frontend | Lace, Demeter, `just frontend`, all screens | Every path clicked through on preprod | Dec 13 AM |
| 8 | Proof and submit | Threat model, review, README, pitch PDF | Acceptance tests A1 to A10 pass; final commit SHA recorded | Dec 13, before 18:00 |

## Status (Dec 12, evening UTC)

| # | Status |
|---|---|
| 0 to 4 | Done and pushed |
| 5 | Validators live on preprod since Dec 11 21:31 UTC (`deployments/preprod.json`, 3ac3fe7); `just bot showcase` passed A3, A5, A6, A7 and A8 on preprod on Dec 12 (c813bb5, transactions in the README). The always on bot host is the owner's choice |
| 6 | Done; live preprod slash in the showcase (B's bond 20 to 15 ADA) |
| 7 | Done and pushed; every transaction checked headless on the devnet. The preprod click through with Lace, and the A4 cheat test, are the owner's |
| 8 | Threat model, internal review, README with preprod tables, pitch PDF with preprod fees, checklist. Last commit of the preprod work: 25ce6ce |

## Spikes (Phase 1)

1. Can the bot build a library vesting claim from the library's Tx3 file on preprod? If not, we use MeshJS builders.
2. Does a withdraw zero script as the vesting beneficiary pass the library vesting validator?
3. How many vesting claims fit in one transaction?

## Rules

- Phases 2 to 5 are the core and must be flawless before Phase 6 starts.
- Nothing is cut without the owner's approval.
- Every claim in the README is backed by a test or a transaction link.

## Risks

| Risk | Plan |
|---|---|
| Tx3 resolution on preprod | Spike 1, with MeshJS as the fallback |
| Hosted bot down during judging | Restart watchdog, and judges can run `just bot` |
| Blockfrost preprod closes Dec 30 | Demeter is the default provider; Koios is also supported |
