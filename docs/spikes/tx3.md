# Spike 1: building runs from Tx3

**Answer: yes. Every run Heartbeat makes (a vesting claim, a roster apply,
each DAO step) resolves from Tx3 through TRP and lands on a devnet.**

## What runs

`off-chain/templates/heartbeat/main.tx3` is Heartbeat's own Tx3 protocol.
Each transaction in it is one job run: the library step the job pays for
and the job's `Run`, together, so the job validator sees the step it pays
for in the same transaction. The library's own protocols
(`off-chain/templates/{vesting,dao,settings}.tx3`, copied unchanged) do the
step alone, so they could not pay the operator.

`src/tx3.ts` picks the template with the same rules as the MeshJS builder
(`runParts` in `src/job.ts`) and works out the values Tx3 has no way to
compute: the slot of now, the next due time, the vesting remainder and the
recipient's share. `src/tx3.devnet.test.ts` proves it on a Dolos devnet:

| Run | Template | Result |
|---|---|---|
| Three vesting claims | `run_vesting_claim` twice, then `run_vesting_claim_final` | the recipient gets every vested lovelace, the job closes, the operator is paid each time |
| Roster apply after its delay | `run_settings_apply` | the roster lists both operators, nothing pending, the job closes |
| DAO accept, end voting, end | `run_dao_accept_draft`, `run_dao_end_voting_stage`, `run_dao_end_proposal` | the proposal NFT is burned, each job paid and closed |

## What we found

**Dolos refuses a script withdrawal given as a witness.** Dolos (1.6.6, the
TRP server) validates a transaction before it submits it, with
pallas-validate. Its Conway check (`check_needed_scripts` in
`pallas-validate/src/phase1/conway.rs`, still the same on pallas main) counts
the scripts of spent inputs and mints as needed, but not of withdrawals or
certificates, and refuses every other witness script (the message says
"an unnecessary Plutus V2 script", though the script is V3). So a vesting
claim, which runs the forwarder as a withdraw zero, was refused even when
built by MeshJS, while the Yaci node accepted the very same transaction.

Reference scripts are left out of that check. So the templates read the
withdrawal scripts (each vesting job's forwarder, and auto_apply) from a
reference input, as the library's own `settings.tx3` does for its
authorizers. Spend and mint scripts stay inline.

The operator publishes each reference copy once, with `publish_script`, to an
address of its own that its runs never spend from (its key without a stake
part), so coin selection cannot spend a copy the same transaction reads. The
copy holds the ledger minimum for its size, which the operator can spend
back at any time, and each run is smaller (cheaper) for not carrying the
script.

Two more Dolos details, for the devnet only: it listens on `[::]` by default,
which fails on a host without IPv6 (`templates/heartbeat/dolos-devnet` is the
same config on 127.0.0.1), and its value check takes no deposit for a legacy
stake registration.

## Template hash

A job's `template` field is the blake2b-256 of the file the bot builds from.
New jobs name `main.tx3` (`HEARTBEAT_TEMPLATE_HASH`). `src/templates.ts`
lists every known hash and `src/templates.test.ts` keeps each in step with
its file, so an edit to a template comes with a new hash.

## Without TRP

The bot builds the same runs with the MeshJS builders when no TRP endpoint is
configured. Both paths follow the same on-chain rules, and the job's template
hash is the same either way.
