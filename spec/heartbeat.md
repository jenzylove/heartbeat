# Heartbeat protocol

Heartbeat is a shared network of bots that run the passive steps of Cardano
contracts on time, for a fee: vesting claims, DAO stage changes and settings
updates from IOG's contracts library. An owner locks a budget in a **job**.
Any **operator** may run the job when it is due, and is paid from the budget
only if the target contract moves in the same transaction. In turns mode,
bonded operators take turns, and the one who misses a turn loses part of a
bond.

Times are POSIX milliseconds. "Now" is the finite lower bound of the
transaction's validity range.

## 1. Actors

| Actor     | Does |
| --------- | ---- |
| Owner     | Creates a job, tops it up, cancels it. Gets the rest of the budget back. |
| Operator  | Runs due jobs and keeps the fee, less the protocol cut. |
| Treasury  | Receives the protocol cut. A deployment parameter. |
| Recipient | Gets the tokens a vesting forwarder releases. |

## 2. Assets

- **Job NFT**: one per job, minted by the job script (policy = job script
  hash). Name = `blake2b_256(serialise_data(seed))` for an output reference
  `seed` the creating transaction spends, so it is unique.
- **Budget**: the lovelace in the job UTxO.
- **Bond**: lovelace an operator locks at the bond script.
- **Roster NFT**: the library settings NFT of the roster instance.

## 3. Scripts

| Script | Purposes | Parameters |
| ------ | -------- | ---------- |
| `job` | mint, spend | `treasury: Address`, `cut_bps`, `treasury_min`, `reserve` |
| `forwarder` | withdraw, publish | `recipient: Address`, `fee_cap`, `vesting_hash`, `job_hash` |
| `bond` | spend | `job_hash`, `roster_policy`, `roster_name`, `exit_delay`, `bond_min` |
| `auto_apply` | withdraw, publish | `job_policy` |

The roster is an instance of the library `settings` validator (unchanged)
whose `current` value is a `Roster` and whose `apply_auth` is `auto_apply`.

## 4. Job

### 4.1 Datum

```
JobDatum {
  owner: Credential,          -- may cancel
  refund: Address,            -- gets the budget back when the job closes
  target_script: ScriptHash,  -- payment script of the target contract
  anchor: Anchor,             -- which instance of the target
  actions: List<Int>,         -- allowed redeemer constructor indexes
  template: ByteArray,        -- blake2b-256 of the Tx3 template the bot uses
  schedule: Recurring { next_due, interval } | Once { due },
  fee: Int,                   -- lovelace per run, before the cut
  turns: Option<Turns { roster_policy, roster_name, grace }>,
  owed: Int,                  -- cut held in the job, not yet paid out
}
Anchor = ByToken { policy, name }   -- the target holds this NFT
       | ByRef { ref }              -- the target is exactly this output
       | Follow { out }             -- output `out` of the tx that made this job UTxO
```

`Follow` exists because a datum cannot name its own transaction's id. After a
run, the job follows the target's continuation by its output index.

### 4.2 Mint

- `Create { seed }`: exactly one token is minted under the policy, named from
  `seed`; `seed` is spent; the token lands in the only output that holds it,
  at the job script, with only lovelace and the NFT, no reference script, an
  inline well formed datum (`fee ≥ 0`, `actions ≠ []`, `interval > 0`,
  `grace ≥ 0`), `owed = 0`, and at least `fee + reserve` lovelace.
- `Burn`: only negative quantities. Each burn is checked by the spend of its
  job UTxO.

### 4.3 Spend

Let `L` be the job's lovelace, `cut = fee * cut_bps / 10000`,
`owed' = owed + cut` and `left = L - (fee - cut)`.

**Run { target_out }**

1. Now ≥ the due time, and the validity range has a finite upper bound at
   most `run_window` (3 minutes) after now. The ledger only checks that the
   lower bound has passed, so without this bound a late run could claim any
   earlier "now".
2. Turns mode, now < due + grace: the operator on turn signs, and the upper
   bound is at or before due + grace, so the run lands inside the grace
   window. The operator on turn at time `t` is
   `operators[(t / turn_length) mod n]`, read from the roster reference input.
3. An input at `target_script` matches the resolved anchor and is spent with a
   redeemer whose constructor index is in `actions`.
4. No other job input spent with `Run` resolves to the same anchor.
5. With a `ByRef` or `Follow` anchor and `target_out = Some(i)`: output `i`
   has the target's address and datum; the next anchor is `Follow(i)`.
6. The run **closes** the job when the schedule is `Once`, or the target does
   not continue (`target_out = None`), or `left - owed' < fee + reserve`.
   Otherwise it **continues**:
   - the one output holding the job NFT is at the same address, holds only
     lovelace and the NFT, and at least `left` lovelace;
   - its datum is the old one with the new anchor, `owed'`, and `next_due`
     advanced to the first `next_due + k*interval` after now (`k ≥ 1`), so a
     late run catches up and is paid once.
7. A closing run burns the NFT, pays `owed'` to the treasury when
   `owed' ≥ treasury_min` (else forgives it), and pays at least
   `left - paid_to_treasury` to `refund`.

The operator's fee is never an output: it is the drop in the job's lovelace,
which the operator takes as change. So no "paid to the operator" check exists
for another output to satisfy twice.

**TopUp**: the continuation has the same datum and more lovelace.

**Sweep**: `owed ≥ treasury_min`; continuation datum is the same with
`owed = 0` and at least `L - owed` lovelace; `owed` is paid to the treasury.

**Cancel**: the owner credential authorizes (key signs, or script runs as
withdraw-0, library `authorization.is_authorized`); the NFT is burned; `owed`
is settled as in a closing run.

Every payment to the treasury or a refund address must carry the inline datum
`job_name`, and only tagged outputs count. Two jobs can never share one
payment.

## 5. Vesting forwarder

A withdraw-0 script used as the `beneficiary` of a library vesting position.
The vesting validator authorizes a claim by seeing this withdrawal. The
forwarder approves when:

1. At least one vesting input names it as beneficiary and is spent with
   `Claim`.
2. Each such claim takes all that has vested by now: for every vested asset,
   the continuation keeps at most `total - vested(now)`, plus `ada_slack`
   (2 ada) when the asset is ada, for the ledger's minimum.
3. Every released token (inputs minus the continuations carrying a claim's
   datum) reaches outputs to `recipient` tagged with the inline datum
   `forwarder_hash`.
4. The recipient's lovelace is at least the released lovelace minus
   `fee_cap` for each job run in the transaction against one of these claims.

## 6. Auto apply

`auto_apply` is a withdraw-0 script used as a settings instance's
`apply_auth`. It approves any transaction that burns no token outside the job
policy. So a bot can `Apply` a proposed value once the settings validator's
own delay has passed, but no one can use it to `Close` (burn) the instance.
Its `publish` handler only accepts registering its stake credential.

## 7. Bonds

`BondDatum { operator, exit_at: Option<Int>, accepted: List<AssetName> }`.
`accepted` holds the job NFT names the operator took on.

- **Slash { job_ref, out }**: the job input at `job_ref` is spent with `Run` in
  this transaction; its job NFT name is in `accepted`; its turns name this bond's roster; now ≥ due + grace; the
  operator on turn at `due` is this bond's operator; no other bond input in
  the transaction is slashed for the same `job_ref` or names the same `out`.
  The penalty is `min(roster.penalty, bond)`. The job's `refund` address gets
  `owner_share`% of it, tagged with the bond's output reference. Unless the
  bond is left under `bond_min`, output `out` continues it: same address and
  datum, at least `bond - penalty`. A bond left under `bond_min` closes and
  its remainder goes to the operator's key address, tagged with the bond.
- **Exit { out }**: the operator signs; output `out` keeps the bond with
  `exit_at ≥ upper bound + exit_delay` and no less lovelace.
- **Accept { out }**: the operator signs; output `out` keeps the bond's
  operator, `exit_at` and lovelace, with a new `accepted` list.
- No output may continue two bonds: a bond's `out` is refused when another
  bond input in the transaction names the same `out`.
- **Withdraw**: the operator signs and now ≥ `exit_at`.

## 8. Library jobs

| Job | Target | Anchor | Actions | Schedule |
| --- | ------ | ------ | ------- | -------- |
| Vesting claim | linear vesting | `ByRef`/`Follow` | `[0]` Claim | Recurring |
| DAO accept draft | proposal | `ByToken` proposal NFT | `[1]` | Once |
| DAO end voting stage | proposal | `ByToken` | `[3]` | Once |
| DAO end proposal | proposal | `ByToken` | `[5]` | Once |
| Settings apply | settings | `ByToken` settings NFT | `[1]` Apply | Once at `next_apply` |

## 9. Invariants and attacks

| Attack | Stopped by |
| ------ | ---------- |
| Cheap copy: run against a look-alike UTxO at another script | 4.3 step 3 checks `target_script` |
| Run against another instance of the target script | anchor match |
| Two jobs paid by one target move | step 4 |
| A late run paid for every missed period | `next_due` jumps past now |
| A late run claims an old "now" to be paid period by period | upper bound at most `run_window` after now |
| Operator on turn runs late but claims an on time "now" | inside grace, the upper bound is at or before due + grace |
| Operator takes more than the fee | continuation ≥ `left`, refund ≥ `left - treasury` |
| Treasury payment below the ledger minimum | cut is owed until `treasury_min` |
| One refund or treasury output counted for two jobs | name tags |
| Budget runs dry and the job is stranded | a run that leaves less than `fee + reserve` closes the job |
| Bot claims a little at a time to farm fees | forwarder: full vested amount |
| Bot keeps claimed tokens | forwarder: tokens to the tagged recipient |
| Off-turn operator front-runs | signature of the operator on turn inside the grace window |
| Slash an operator who was on time | slash needs now ≥ due + grace |
| Frame an operator with a self made, backdated job | slash needs the job in `accepted` |
| Exit two bonds into one output | no output continues two bonds |
| Slash twice for one late turn | one slash per `job_ref`, distinct `out` |
| Operator leaves just before a slash | `exit_delay` |
| Close the roster through `auto_apply` | `auto_apply` refuses foreign burns |

Each row has a unit test in `on-chain/lib/heartbeat/tests/`. `on-chain/attacks.tsv`
names them, and `just test` prints the table with each row's result.

## 10. Trust and limits

- The owner chooses the roster in `turns`; a fake roster only affects that
  owner's job. Bonds trust only the roster named in their parameters.
- The `template` hash is not checked on chain. It tells bots which Tx3
  template to build from, and the bot refuses a template whose hash differs.
- Vesting through the forwarder releases tokens to a fixed recipient. To
  change the recipient, the locker cancels after `recovery_time`.
