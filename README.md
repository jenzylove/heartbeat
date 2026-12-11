# Heartbeat

**Your contracts, on time, without servers.**

Cardano contracts cannot act on their own. Every vesting payout, DAO stage
change and settings update needs someone to send a transaction, and today each
protocol runs its own bot for that. Heartbeat is one shared network of bots
for the passive steps of IOG's contracts library.

- An owner locks a budget in a **job** that names a contract instance and the
  action to run on it.
- Any operator may run the job when it is due. The validator pays the fee
  **only if the target contract moves in the same transaction**, with an
  allowed action. No proof, no pay.
- Vesting claims go through a **forwarder** script, so every released token
  reaches the recipient. The recipient never signs again.
- In **turns mode**, bonded operators take turns. Whoever misses a turn loses
  part of a bond, and the owner gets a share.

Built for the Always True Cardano DevX Hackathon (Dec 2026).

## Team

- [jenzylove](https://github.com/jenzylove)

## What runs today

| Job | Library contract | Checked |
| --- | ---------------- | ------- |
| Vesting claim for a recipient, grouped up to 5 a transaction | linear vesting, with the Heartbeat forwarder as beneficiary | unit tests, devnet end to end |
| DAO accept draft, end voting, end proposal | DAO proposal | unit tests, devnet end to end |
| Settings apply after the delay | settings, with `auto_apply` as apply auth | unit tests, devnet end to end |
| Turns, bonds and slashing | roster as a settings instance | unit tests, devnet end to end |

Every rule, and the attack each one stops, is in
[`spec/heartbeat.md`](spec/heartbeat.md). The threat model is in
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) and the internal review in
[`docs/REVIEW.md`](docs/REVIEW.md).

## Try it

```bash
cp frontend/.env.example frontend/.env.local   # a Blockfrost, Demeter or Koios key, or none
just frontend                                  # http://localhost:5173, connect Lace
```

The app has five screens: **Pay me every 2 minutes** (one signature, three
releases to your own wallet), **Create a job** (vesting, settings apply or DAO
steps), **My jobs** (top up, cancel), **Network** (open jobs, runs, lateness,
grouped runs and their cost per job, operators, bonds, slashes) and the
**Cheat test** (try to keep the money or run early, and see the refusal). See
[`frontend/README.md`](frontend/README.md).

Run a bot of your own:

```bash
cp off-chain/.env.example off-chain/.env.local   # a test wallet mnemonic
just bot status        # your address, bond and every job's state
just bot bond lock 30  # join the roster's turns (once the admin adds you)
just bot               # run due jobs until stopped
```

## Proof

`just test` runs 183 Aiken checks, the off-chain tests, the frontend's type
check and a devnet smoke test, and prints the attack table from the test
results:

| Attack | Stopped by |
| ------ | ---------- |
| Paid without the target moving | the target is spent in the same transaction, with an allowed action |
| A look-alike UTxO or another instance of the target | target script and anchor checks |
| Two jobs paid by one target move | one run per anchor in a transaction |
| Run early, run twice, paid for every missed period | due time, `next_due` jumps past now, 3 minute validity window |
| Take more than the fee, skip the cut | budget accounting, owed cut |
| Keep the claimed money, claim a little at a time | forwarder: everything vested, all to the tagged recipient |
| Run another operator's turn, or run late and hide it | on turn signature inside grace, which must close by due + grace |
| Slash an on time operator, slash twice, leave before a slash | grace, one slash per late run, exit delay |
| Close the roster through `auto_apply` | `auto_apply` refuses foreign burns |

`just bot showcase` runs the preprod acceptance tests end to end with a
running bot. On the local devnet it passes every one:

| Test | Devnet result |
| ---- | ------------- |
| A3 three releases to a wallet that never signs again | pass |
| A5 a grouped run of 5 vesting jobs | pass, 0.257 ADA network fee a job |
| A6 a DAO proposal accepted, frozen and ended by bots | pass |
| A7 a roster change applied by a bot after the delay | pass |
| A8 a missed turn slashes the late operator | pass, its bond 30 to 25 ADA, half to the owner |

## Preprod deployment

Filled in from `deployments/preprod.json` and the showcase run once
deployed.

| Script | Hash / policy id | Address |
| ------ | ---------------- | ------- |
| job | to be deployed | to be deployed |
| bond | to be deployed | to be deployed |
| auto_apply | to be deployed | to be deployed |
| roster (settings) | to be deployed | to be deployed |

| Test | Preprod transactions |
| ---- | -------------------- |
| A3 | to be run |
| A4 cheat test refused | to be run |
| A5 | to be run |
| A6 | to be run |
| A7 | to be run |
| A8 | to be run |

### Deploy it yourself

Two throwaway preprod wallets, A (the operator that runs) and B (an operator
that never runs, so a turn is missed). Fund A from the
[Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)
(one request is enough); the showcase sends B what it needs.

```bash
cp off-chain/.env.example off-chain/.env.local
# set MNEMONIC (A) and MNEMONIC_B (B); a provider key is optional (Koios by default)
just bot status                                   # prints A's key hash
just bot deploy --operators <A key hash>,<B key hash>
just bot bond lock 30
just bot showcase                                 # about 25 minutes; prints the results table
just bot                                          # keep a bot running for the app
```

`deployments/preprod.json` is what the app and every bot read; commit it.

## Layout

```
heartbeat/
├── on-chain/      Aiken validators: job, forwarder, bond, auto_apply, and the attack table
├── off-chain/     MeshJS bindings, Tx3 templates, the operator bot, devnet tests
├── frontend/      Vite and React app for owners and the public network page
├── devnet/        Yaci DevKit throwaway chain
├── deployments/   the preprod deployment every bot and the app read
├── blueprint/     plutus.json (built)
├── spec/          protocol specification
└── docs/          PRD, plan, threat model, review, pitch, submission checklist
```

## Commands

Needs [Aiken](https://aiken-lang.org) v1.1.24, [just](https://just.systems),
Node 22 and, for the devnet tests, `npm install -g @bloxbean/yaci-devkit`.

```bash
just build      # validators, blueprint, off-chain library, app
just test       # Aiken tests and the attack table, off-chain tests, app type check, devnet smoke test
just frontend   # the app
just bot help   # the operator bot and its commands
just clean
```

The network is preprod (`CARDANO_NETWORK` in `.env`). A local devnet takes
over when `INDEXER_URL` is set (`just -f devnet/Justfile dev`).

## Built with

- [cardano-init](https://github.com/input-output-hk/cardano-init) scaffold
- IOG [contracts library](https://github.com/input-output-hk/contracts-library)
  (Aiken modules and MeshJS builders, Apache-2.0), used unchanged
- [Tx3](https://tx3.land): the bot builds runs from Heartbeat's own Tx3
  protocol and the library's `.tx3` files
- Aiken, MeshJS, Yaci DevKit, Lace, and Blockfrost, Demeter or Koios as the
  provider
