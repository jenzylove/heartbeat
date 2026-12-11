# Spike 3: vesting claims per transaction

**Answer: five claims fit in one transaction, and each one then costs the
operator about 40 percent less than a claim run alone.**

The bot puts every due vesting job into one transaction, up to `maxGroup`
(five by default). If a group fails to build or submit, it runs the same jobs
one by one, so a group never blocks a job.

## Measured on the Yaci devnet

From `off-chain/src/bot.devnet.test.ts`: six vesting jobs for two recipients,
two rounds, plus one roster change run by the same bot.

| Run | Jobs | Fee (lovelace) | Size (bytes) | Fee a job |
| --- | ---: | ---: | ---: | ---: |
| Round 1 group | 5 | 1,762,807 | 4,033 | 352,561 |
| Round 1 single | 1 | 490,281 | 1,147 | 490,281 |
| Round 2 group | 5 | 1,355,923 | 2,332 | 271,184 |
| Round 2 single | 1 | 451,645 | 846 | 451,645 |
| Roster change | 1 | 378,341 | 881 | 378,341 |

The second round is cheaper than the first because the last claim of each
position spends without a continuation output.

## What made it fit

The first attempt carried every script in the transaction: the job script,
the library vesting script and one forwarder per recipient came to 19,643
bytes for five claims, over the 16,384 byte limit. The bot now keeps a
reference copy of every script it runs at its **store**, its key's
enterprise address, which its own coin selection never spends. Runs read
the scripts from there, and the same five claims take 4,033 bytes.

The copies are the operator's own money, parked at its own address. They
are published once, the first time a script is needed.

## What limits a group

- **Size:** about 400 to 600 bytes a claim with reference scripts, so the
  size limit allows far more than five.
- **Execution units:** each claim runs the job, vesting and forwarder
  scripts. Five stays well inside the per transaction budget on the devnet.
  Raising `maxGroup` is safe because a failed group falls back to singles.
- **Turns:** a job in turns mode runs alone, since it carries the roster as
  a reference input, a signature inside the grace window, and possibly a
  slash.
