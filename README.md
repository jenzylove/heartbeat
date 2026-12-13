# Heartbeat

[![CI](https://github.com/jenzylove/heartbeat/actions/workflows/ci.yml/badge.svg)](https://github.com/jenzylove/heartbeat/actions/workflows/ci.yml)

**Your contracts, on time, run by a shared network of bots.**

**Live app: [heartbeat-cardano.vercel.app](https://heartbeat-cardano.vercel.app)**, on Cardano preprod. No wallet needed to look around: a real job runs on the front page, and the cheat test works without signing anything.

![Heartbeat: the front page with a live job read from preprod](docs/img/hero.png)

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
- In **turns mode**, bonded operators take turns. Each operator names the
  jobs it accepts in its bond; whoever misses a turn on an accepted job loses
  part of the bond, and the owner gets a share.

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

Open [heartbeat-cardano.vercel.app](https://heartbeat-cardano.vercel.app). Without a wallet you can:

- watch a **live job**: job [`3343fb4fcf…`](https://preprod.cardanoscan.io/transaction/c0ed682162598384875fd5180b62f19131e505d34ad309d11482f6c093367b43) pays a test wallet about 1.5 ADA every 10 minutes until Dec 21 2026. The front page reads its budget, the vesting left, the countdown and the last runs from the chain;
- run the **cheat test** against it: the cheating transaction is built from a public address against the live chain, every script runs, nothing is signed or sent;
- read **For teams**: how a team uses it without an account, with a cost calculator from the measured fees.

With Lace on Preprod and test ADA from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet), **Pay me every 2 minutes** and **Create a job** take one signature.

The hosted app reads the chain through a small relay ([`frontend/hosting/api/chain.js`](frontend/hosting/api/chain.js)) that keeps the provider key on the server. To run it locally instead:

```bash
cp frontend/.env.example frontend/.env.local   # a Demeter preprod key (or an existing Blockfrost one)
just frontend                                  # http://localhost:5173, connect Lace
```

The app has five screens: **Pay me every 2 minutes** (one signature, three
releases to your own wallet), **Create a job** (vesting, settings apply or DAO
steps), **My jobs** (top up, cancel), **Network** (open jobs, runs, lateness,
grouped runs and their cost per job, operators, bonds, slashes) and the
**Cheat test** (try to keep the money or run early, and see the refusal). See
[`frontend/README.md`](frontend/README.md).

A Heartbeat operator runs around the clock on preprod, built from this
repository's [`Dockerfile`](Dockerfile): it compiles the validators with the
pinned Aiken and runs `just bot`, checking for due jobs every 20 seconds
through Demeter. Its
address is
[`addr_test1qqjzy0fg…28hf3q`](https://preprod.cardanoscan.io/address/addr_test1qqjzy0fgmmd293gzdhsd66awqhtkle9skdzs4hd8ymad03qqhn4nxma5uu6gpyl4mmmp4phpezendaz88ah264vx7aks28hf3q),
so every run it makes, and every fee it earns, is on the explorer. It runs open
jobs; it is not on the roster, so it never takes a turn.

Run a bot of your own:

```bash
cp off-chain/.env.example off-chain/.env.local   # a test wallet mnemonic
just bot status        # your address, bond and every job's state
just bot bond lock 30  # join the roster's turns (once the admin adds you)
just bot               # run due jobs until stopped
```

## Proof

![Every beat on the landing page links a real preprod transaction](docs/img/proof.png)

`just test` runs 189 Aiken checks (90 of them Heartbeat's own validator tests), the off-chain tests, the frontend's type
check and a devnet smoke test, and prints the attack table from the test
results: 27 attacks, each refused by a named test. The main ones:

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
| Frame an operator with a job it never took on | a slash counts only for a job named in the bond's accepted list |
| Exit two bonds into one output, keep a closed out bond's remainder | one output per bond, the remainder goes back to the operator |
| Close the roster through `auto_apply` | `auto_apply` refuses foreign burns |

`just bot showcase` runs the preprod acceptance tests end to end with a
running bot. On the local devnet it passes every one:

| Test | Devnet result |
| ---- | ------------- |
| A3 three releases to a wallet that never signs again | pass |
| A5 a grouped run of 5 vesting jobs | pass, 0.257 ADA network fee a job |
| A6 a DAO proposal accepted, frozen and ended by bots | pass |
| A7 a roster change applied by a bot after the delay | pass |
| A8 a missed turn on an accepted job slashes the late operator | pass, its bond 30 to 25 ADA, half to the owner |

## Preprod deployment

Live on preprod since 2026-12-11 21:31 UTC, from
`deployments/preprod.json`. Roster: operators A and B, turns of 120 s,
penalty 5 ADA, owner share 50%, apply delay 120 s, bond exit delay 600 s,
bond minimum 10 ADA.

| Script | Hash / policy id | Address |
| ------ | ---------------- | ------- |
| job | `4f0a6e964aa5cd5b5832ec0645c3353915938e3970f5048edc2f8579` | [`addr_test1wp8s5m5kf2ju6k6cxtkqv3wrx5u3tyuw89c02pywmshc27g3s96uu`](https://preprod.cardanoscan.io/address/addr_test1wp8s5m5kf2ju6k6cxtkqv3wrx5u3tyuw89c02pywmshc27g3s96uu) |
| bond | `d4eacdf924344bc8e8e5862e0f3b4d95b64199a2081599975607347d` | [`addr_test1wr2w4n0eys6yhj8gukrzuremfk2mvsve5gyptxvh2crnglgg6jz5u`](https://preprod.cardanoscan.io/address/addr_test1wr2w4n0eys6yhj8gukrzuremfk2mvsve5gyptxvh2crnglgg6jz5u) |
| auto_apply | `5c1c28d431a38df355dfa96a41ef270915b26a4170ad19ce00863c3f` | withdraw script, registered in [7d0baddc02…](https://preprod.cardanoscan.io/transaction/7d0baddc020cacd75ffc411da1678e13ffab851dd450170e48744d1b6bab6b91) |
| roster (settings) | `f40d347074fefda98847fbc35213f4355d6d2be56805a2e87b745591` | [`addr_test1wr6q6drswnl0m2vgglaux5sn7s646mftu45qtghg0d69tygl4ydza`](https://preprod.cardanoscan.io/address/addr_test1wr6q6drswnl0m2vgglaux5sn7s646mftu45qtghg0d69tygl4ydza), launched in [bf236e5486…](https://preprod.cardanoscan.io/transaction/bf236e54861628d4cbfe108ba6c0e8b2b919612a31488ea18943dd9fc886e5ea) |

**Bond script, second version (2026-12-13).** An outside review found that the
first bond script would slash for any late job that named the roster, so
anyone could create a job only they could move and frame an honest operator.
The bond datum now lists the jobs its operator accepted (`Accept`, signed by
the operator), and a slash counts only for one of them. The job script, the
roster and every job are unchanged; only the bond address moved. On the new
address, the hosted operator locked 30 ADA in [8eaa4b251a…](https://preprod.cardanoscan.io/transaction/8eaa4b251af5961cd13b44e0abe7de6403b33537b5d2c9dceb9fa2d8f2a6c4e1) and accepted a live
job in [fd04d006bb…](https://preprod.cardanoscan.io/transaction/fd04d006bbb8c2f2b837dea200338f7eb59040d2837f04ba803a38ddc0cc3c2a). The slash itself runs end to end on the devnet in CI
(`bond.devnet.test.ts`).

The showcase below ran on the first bond script, at
[`addr_test1wr8756…`](https://preprod.cardanoscan.io/address/addr_test1wr8756khtxw7av08u5zt6h7zl2vudccha66ym7lde2ygjkcmjyxj4).
Operator A's 30 ADA bond there: [2455de2e8d…](https://preprod.cardanoscan.io/transaction/2455de2e8dd7c538f878513b5b9fc4a42424132f0716148cfbde10b676c00257).

`just bot showcase` on preprod, finished 2026-12-12 21:10 UTC, every test passed
(`deployments/preprod-showcase.json`):

| Test | Result | Preprod transactions |
| ---- | ------ | -------------------- |
| A3 three releases, no signature | pass | [fbf89f4739…](https://preprod.cardanoscan.io/transaction/fbf89f4739ff4f03d9fc49998d88dc77b89212bfc54ef3b31b9b153862dbeb73), [7486a571a5…](https://preprod.cardanoscan.io/transaction/7486a571a569e4514e7cc9626681ac1f570267dce10cb5920bc609d228bb1b4d), [94ffdfd7c6…](https://preprod.cardanoscan.io/transaction/94ffdfd7c6d387c905383c529d743f7d19ad802568b4eec5a585044825c1f260) |
| A4 cheat test refused | pass, in the hosted app with no wallet: "keep the money" refused by the forwarder, "run it early" refused as not due ([screenshot](docs/img/cheat.png)) | built and evaluated against job `3343fb4fcf…`, never sent |
| A5 grouped run | pass, 5 jobs in one transaction, 0.260 ADA network fee a job (0.527 alone) | [b42d045f20…](https://preprod.cardanoscan.io/transaction/b42d045f20340c70a685436b29cde89c5aaf037bfe2eb6366cbfdc21006fdb57) |
| A6 DAO accepted, frozen, ended | pass | [6a4517de58…](https://preprod.cardanoscan.io/transaction/6a4517de58cb8a1fc7b87087e1321d42a3f5f692f50e78d9b3ed1966a91260fc), [af1947c138…](https://preprod.cardanoscan.io/transaction/af1947c138532f066b35351966876752860d9b1c4f00ba1b2408432d8360eb7f), [c80617eae9…](https://preprod.cardanoscan.io/transaction/c80617eae9a0727bafcac2a0af9dd02de7572b98ec25d722405430143b3a8cde) |
| A7 settings applied after delay | pass | [1ccd5f13b0…](https://preprod.cardanoscan.io/transaction/1ccd5f13b0c78c33ed150b538569eee078396b71c5266ae61d7f638cce8475f5) |
| A8 late operator slashed (first bond script) | pass, B's bond 20 to 15 ADA | [f242e721ef…](https://preprod.cardanoscan.io/transaction/f242e721efd17dffb94389596eeca17dcfe8d1ec059355dee477375a3dedd7ca) |

### From the app, with Lace, run by the hosted operator

On 2026-12-13 a Lace wallet on preprod used **Pay me every 2 minutes** in the
app (`just frontend`, with a Demeter key). One signature created the job; the
hosted operator then sent all three releases, and the wallet never signed again.

| Step | Preprod transaction |
| ---- | ------------------- |
| Job created in the app, signed once in Lace | [4d0675c503…](https://preprod.cardanoscan.io/transaction/4d0675c50392eaf21b8adc84449abf3fe84b504e213941b3904986414ceeae63) |
| Release 1, by the hosted operator | [8b6aa49279…](https://preprod.cardanoscan.io/transaction/8b6aa492791250e51a64fb6ad5148df7834eba4f2f69374a1937736022204109) |
| Release 2 | [3ac0b4c886…](https://preprod.cardanoscan.io/transaction/3ac0b4c886b4dba78e27233577f4fed5f32cb0cf914f152e2f8f236c5e437ec7) |
| Release 3 | [489511b4de…](https://preprod.cardanoscan.io/transaction/489511b4de842e24827f651aad130d356d4a3e10fd242ffc1f6edc5f774382da) |

Release 1 ran about three minutes after it was due: the operator was then
reading the chain through Koios's public tier, which was answering it with
HTTP 429. It now reads through Demeter, and releases 2 and 3 ran within about
a minute and a half of their due times.

### Deploy it yourself

Two throwaway preprod wallets, A (the operator that runs) and B (an operator
that never runs, so a turn is missed). Fund A from the
[Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)
(one request is enough); the showcase sends B what it needs.

```bash
cp off-chain/.env.example off-chain/.env.local
# set MNEMONIC (A), MNEMONIC_B (B) and DEMETER_API_KEY; without a key it uses Koios's rate limited public tier
just bot status                                   # prints A's key hash
just bot deploy --operators <A key hash>,<B key hash>
just bot bond lock 30
just bot showcase                                 # about 25 minutes; prints the results table
just bot                                          # keep a bot running for the app
```

`deployments/preprod.json` is what the app and every bot read; commit it.

## Scope and limits

Written down so nobody is surprised; each one is in
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) §5.

- **A recurring job that follows a moving position can be ended early.** An
  operator may run it and report that the target did not continue, which
  closes the job and refunds the rest of the budget to the owner. No money
  is lost; the owner creates the job again.
- **After a vesting position has fully vested,** an operator can keep running
  its job against a look alike output it creates at the vesting address, and
  be paid until the budget is spent. Budgets made in the app cover only the
  planned releases.
- **A bond locked already exiting can leave at any time.** The network page
  counts only bonds that are staying.
- **The roster admin can change turns mode terms.** The penalty, the owner's
  share, the turn length and the operator order live in the roster, which its
  admin can change after a 2 minute apply delay, while an operator needs 10
  minutes to exit. A slash reads the values at that moment. The next step is
  to copy the terms into the bond when it accepts a job.
- **Turns mode on preprod.** The hosted bot's bond is real and has accepted a
  live job, but the hosted bot is not on the roster, so no live turn can
  slash it. Slashing is proven on the devnet, in CI.
- **The forwarder has no single address.** It is made per recipient, so it is
  not in the table above; its address comes from the recipient's key.
- **Preprod only.** Nothing is deployed on mainnet.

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
The three Tx3 devnet tests also need [Dolos](https://github.com/txpipe/dolos)
1.6.6 (the Tx3 toolchain's, or `DOLOS_BIN`); without it they skip. CI installs
both and fails on any skipped devnet test.

```bash
just build      # validators, blueprint, off-chain library, app
just test       # Aiken tests and the attack table, off-chain tests, app type check, devnet smoke test
just frontend   # the app
just bot help   # the operator bot and its commands
just clean
```

The network is preprod (`CARDANO_NETWORK` in `.env`). A local devnet takes
over when `INDEXER_URL` is set (`just -f devnet/Justfile dev`).

## Developer feedback

What we hit with the official tools, for the teams that build them.

- **Dolos refuses a withdraw zero script given as a witness.** Dolos 1.6.6,
  as the Tx3 TRP server, checks a transaction before submitting it with
  pallas-validate. On Conway, `check_needed_scripts` counts the scripts of
  spent inputs and mints, not of withdrawals, so a vesting claim through our
  forwarder (a withdraw zero script) is refused as "an unnecessary Plutus V2
  script", though the script is V3. The Yaci node accepts the same
  transaction. Workaround: give withdrawal scripts as reference inputs, which
  that check leaves out. Close to pallas
  [#750](https://github.com/txpipe/pallas/issues/750) (redeemers) and
  [#890](https://github.com/txpipe/pallas/issues/890) (Babbage). Details in
  [`docs/spikes/tx3.md`](docs/spikes/tx3.md).
- **Dolos devnet on a host without IPv6.** It listens on `[::]` by default
  and fails to start; `off-chain/templates/heartbeat/dolos-devnet` binds
  127.0.0.1.
- **Line endings change a Tx3 template's hash.** A job names its template by
  the file's hash, so a Windows checkout with `core.autocrlf` breaks it.
  [`.gitattributes`](.gitattributes) pins LF.
- **`just frontend` on a fresh clone.** The scaffold's off-chain package
  bundles a null blueprint when the validators have not been built yet, and
  the app then has no scripts. Our `frontend/Justfile` builds them first.

## Built with

- [cardano-init](https://github.com/input-output-hk/cardano-init) scaffold
- IOG [contracts library](https://github.com/input-output-hk/contracts-library)
  (Aiken modules and MeshJS builders, Apache-2.0), used unchanged
- [Tx3](https://tx3.land): the bot builds runs from Heartbeat's own Tx3
  protocol and the library's `.tx3` files when a TRP server is set
  (`TRP_URL`), as in CI against Dolos; the hosted bot builds the same runs
  with MeshJS
- Aiken, MeshJS, Yaci DevKit, Lace, and Blockfrost, Demeter or Koios as the
  provider

## License

MIT, see [LICENSE](LICENSE). Clone it, run your own bot, or build on the off chain library.
