# Submission checklist

Ticked only from the live repo and the live preprod app, never from intent.
An item that exists in code but has not been checked live says so.

- [x] 1a. First commit is the untouched cardano-init project (e956068)
- [x] 1b. The product uses ContractsLibrary: Aiken modules as a dependency, the vesting, DAO and settings validators unchanged, the MeshJS builders vendored in `off-chain/vendor/`
- [x] 2. `just build` and `just test` pass, including the devnet end to end test and our own validator tests (CI on every push, Dec 13: 189 Aiken checks, 27 of 27 attacks refused, every off-chain and devnet test passing)
- [x] 3. Validators on preprod, with script addresses and policy IDs in the README (deployed Dec 11 21:31 UTC, 3ac3fe7)
- [x] 4. Frontend runs on preprod with one command (`just frontend`), with `.env.example` and the judge's own key: checked live on Dec 13 with a Demeter key (on a fresh clone it now builds the validators first). Koios's public tier is refused by browsers (no CORS header), so the docs ask for a Demeter or Blockfrost key
- [x] 5. Pitch showing profitability: `docs/pitch.pdf` (source `docs/PITCH.md`)
- [x] 6. Unit tests on chain (189 Aiken checks) and off chain (Vitest)
- [x] 7. End to end on preprod: `just bot showcase` passed A3, A5, A6, A7 and A8 on Dec 12 (c813bb5, transactions in the README)
- [x] 8. Lace wallet support: on Dec 13 a Lace wallet on preprod connected, created a Pay me job with one signature (4d0675c5), and received three releases from the hosted operator (README, Proof)
- [x] 9. Demeter as provider: the app and the hosted operator both read preprod through a Demeter Blockfrost port (Dec 13)
- [x] 10. README names the team and gives an overview
- [x] 11. CI runs `just build` and `just test` on every push, the Yaci devnet end to end and the Dolos Tx3 tests included, and fails on any skipped devnet test
- [x] 12. A hosted operator runs around the clock on preprod (Railway, built from the `Dockerfile`)
- [x] 13. A4 cheat test refused, checked in the hosted app on preprod with no wallet, against the live demo job (Dec 13, docs/img/cheat.png)
- [x] 14. Hosted app: https://heartbeat-cardano.vercel.app, chain reads through a server side relay, no key in the page (Dec 13)
- [x] 15. MIT license, repo public, description, homepage and topics set on GitHub (Dec 13)
