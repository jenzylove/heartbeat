# Submission checklist

Ticked only from the live repo and the live preprod app, never from intent.
An item that exists in code but has not been checked live says so.

- [x] 1a. First commit is the untouched cardano-init project (e956068)
- [x] 1b. The product uses ContractsLibrary: Aiken modules as a dependency, the vesting, DAO and settings validators unchanged, the MeshJS builders vendored in `off-chain/vendor/`
- [x] 2. `just build` and `just test` pass, including the devnet end to end test and our own validator tests (clean clone of 181ca55, Dec 11: 183 Aiken checks, 24 of 24 attacks refused, 20 of 20 off-chain and devnet tests)
- [x] 3. Validators on preprod, with script addresses and policy IDs in the README (deployed Dec 11 21:31 UTC, 3ac3fe7)
- [ ] 4. Frontend runs on preprod with one command (`just frontend`), with `.env.example` and the judge's own Blockfrost, Koios or Demeter key (runs on the devnet; the preprod deployment is live, a live click through on preprod is still to do)
- [x] 5. Pitch showing profitability: `docs/pitch.pdf` (source `docs/PITCH.md`)
- [x] 6. Unit tests on chain (183 Aiken checks) and off chain (Vitest)
- [x] 7. End to end on preprod: `just bot showcase` passed A3, A5, A6, A7 and A8 on Dec 12 (c813bb5, transactions in the README)
- [ ] 8. Lace wallet support (CIP-30 connect in the app; needs a live click through)
- [ ] 9. Demeter as provider (in the app and the bot; needs a live check with a Demeter key)
- [x] 10. README names the team and gives an overview
