# Submission checklist

Ticked only from the live repo and the live preprod app, never from intent.

- [x] 1a. First commit is the untouched cardano-init project (e956068)
- [ ] 1b. The product uses ContractsLibrary
- [ ] 2. `just build` and `just test` pass, including the devnet end to end test and our own validator tests
- [ ] 3. Validators on preprod, with script addresses and policy IDs in the README
- [ ] 4. Frontend runs on preprod with one command (`just frontend`), with `.env.example` and the judge's own Blockfrost, Koios or Demeter key
- [ ] 5. Pitch showing profitability (PDF in the repo if not shortlisted)
- [ ] 6. Unit tests on chain and off chain
- [ ] 7. End to end on preprod
- [ ] 8. Lace wallet support
- [ ] 9. Demeter as provider
- [ ] 10. README names the team and gives an overview
