# Tx3 templates

## Heartbeat protocol

`heartbeat/main.tx3` is what the bot builds runs from. Each transaction is
one job run: the library step the job pays for and the job's `Run`, together
(see the comments at the top of the file and `docs/spikes/tx3.md`).

| Transaction | Run |
|---|---|
| `run_settings_apply` | apply a roster change after its delay |
| `run_dao_accept_draft`, `run_dao_end_voting_stage`, `run_dao_end_proposal` | the DAO steps |
| `run_vesting_claim`, `run_vesting_claim_close`, `run_vesting_claim_final` | a vesting claim forwarded to the recipient |
| `publish_script` | the operator's reference copy of a withdrawal script |

Every closing run also comes as `_treasury`, which pays the owed cut. The
generated TypeScript client is committed in `../src/tx3/client`; regenerate it
with `trix codegen` from `heartbeat/`. `heartbeat/dolos-devnet` is a Dolos
devnet for `src/tx3.devnet.test.ts`.

## Library protocols

Copies of the IOG contracts library's Tx3 protocols, unchanged, from
`offchain/tx3/{vesting,dao,settings}/main.tx3` at contracts-library commit
34747a100eb1be1c0477eec2ff09c2e76b9c614e (Apache-2.0, see
`../vendor/contracts-library-meshjs/LICENSE`).

Each Heartbeat job stores the blake2b-256 hash of the template it runs in its
`template` field (`src/templates.ts`). New jobs name `heartbeat/main.tx3`; a
job may also name one of these, and the bot runs the same step. A job naming
any other hash is skipped:

| Template | Transaction | Job |
|---|---|---|
| `vesting.tx3` | `claim`, `claim_full` | vesting claim |
| `dao.tx3` | `accept_draft`, `end_voting_stage`, `end_proposal` | DAO steps |
| `settings.tx3` | `apply_script_authorized` | settings apply |
