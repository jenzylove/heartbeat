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
- In turns mode, bonded operators take turns. Whoever misses a turn loses part
  of a bond, and the owner gets a share.

Built for the Always True Cardano DevX Hackathon (Dec 2026).

## Team

- [jenzylove](https://github.com/jenzylove)

## What runs today

| Job | Library contract | Status |
| --- | ---------------- | ------ |
| Vesting claim for a recipient | linear vesting + Heartbeat forwarder | contracts and unit tests |
| DAO accept draft, end voting, end proposal | DAO proposal | contracts and unit tests |
| Settings apply after the delay | settings | contracts and unit tests |

See [`spec/heartbeat.md`](spec/heartbeat.md) for every rule and the attack
each one stops.

## Preprod deployment

Script addresses and policy ids are listed here once deployed to preprod.

| Script | Hash / policy id | Address |
| ------ | ---------------- | ------- |
| job | to be deployed | to be deployed |
| auto_apply | to be deployed | to be deployed |
| bond | to be deployed | to be deployed |

## Layout

```
heartbeat/
├── on-chain/      Aiken validators: job, forwarder, bond, auto_apply
├── off-chain/     MeshJS bindings, the operator bot, devnet tests
├── devnet/        Yaci DevKit throwaway chain
├── blueprint/     plutus.json (built)
├── spec/          protocol specification
└── docs/          PRD, plan, submission checklist
```

## Commands

Needs [Aiken](https://aiken-lang.org) v1.1.24, [just](https://just.systems),
Node 22 and, for the devnet tests, `npm install -g @bloxbean/yaci-devkit`.

```bash
just build   # validators, blueprint, off-chain library
just test    # Aiken unit tests, off-chain tests, then devnet end to end tests
just clean
```

The network is preprod (`CARDANO_NETWORK` in `.env`). A local devnet takes
over when `INDEXER_URL` is set. For preprod, copy `off-chain/.env.example` to
`off-chain/.env.local` and set a Blockfrost or Demeter key and a test wallet
mnemonic.

## Built with

- [cardano-init](https://github.com/input-output-hk/cardano-init) scaffold
- IOG [contracts library](https://github.com/input-output-hk/contracts-library)
  (Aiken modules and MeshJS builders, Apache-2.0)
- Aiken, MeshJS, Yaci DevKit
