# Spike 2: a script as the vesting beneficiary

**Answer: yes.**

The library's linear vesting validator authorizes the beneficiary with
`authorization.is_authorized`. For a script credential, that means the
script's withdraw zero runs in the same transaction. So the Heartbeat
forwarder, a withdraw zero script, can be the beneficiary, and any operator
can claim as long as the forwarder approves.

The forwarder approves a claim only if:

- the claim takes all that has vested;
- every released token goes to the recipient, tagged with the forwarder's hash;
- the recipient's lovelace is at least the released lovelace minus the fee cap.

Proof:

- `on-chain/lib/heartbeat/tests/forwarder.ak`: unit tests for each rule.
- `off-chain/src/vesting.devnet.test.ts`: on a Yaci devnet, a position is
  locked with its job in one transaction, an operator claims three times for
  the recipient, and an operator who redirects the released ADA to itself is
  refused by the chain.

The forwarder's stake credential must be registered once before the first
claim. The vesting job's creation transaction does it.
