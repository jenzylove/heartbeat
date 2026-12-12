# Heartbeat app

The web app for job owners and anyone curious: Vite, React and MeshJS, with
Lace or any CIP-30 wallet. It reads the deployment from
`../deployments/<network>.json` and builds every transaction in the browser
with the off-chain package's own builders, so the app and the bot agree on
every rule.

## Start it

```bash
cp frontend/.env.example frontend/.env.local   # add a Demeter or Blockfrost preprod key
just frontend                                  # http://localhost:5173
```

On preprod it talks to Demeter or Blockfrost, whichever key `.env.local`
holds. Koios is supported too, but as of Dec 13 2026 its public tier sends
the CORS header only on preflight requests, so a browser refuses its answers
(the bot, which runs in Node, is not affected); use Koios in the app only
with a token if that changes. When the root `.env` has
`INDEXER_URL` set by a running Yaci devnet, the app talks to the devnet
instead, through the dev server, and offers a throwaway test wallet funded
from the devnet faucet.

## Screens

| Screen | What it does |
|---|---|
| Home | What Heartbeat is, in four steps, and the two front door buttons. |
| Pay me every 2 minutes | One signature locks 9 ADA in a vesting job that pays the same wallet 3 ADA three times, then refunds the unused budget. The page watches each release arrive. |
| Create a job | A vesting schedule to any address, a settings apply after its delay, or the steps of a DAO proposal. Fee, budget and turns mode with a grace window. |
| My jobs | Every job the wallet owns: next due time, budget left, runs so far and left, why a bot would refuse it. Top up (library jobs) and cancel. |
| Network | Open jobs and whether bots will run them, recent runs with lateness, grouped runs and their cost per job, operators on turn, bonds and slashes. |
| Cheat test | Two cheats against a live vesting job: keep the released money, or run it early. Each is built against the chain, which runs every script, and never sent. The page shows the plain reason it was refused. |

## Checked

- `npm run typecheck` and `npm run build` pass.
- `just -f frontend/Justfile flows` runs every transaction the app sends,
  through the same `src/lib` code the pages call, against a local devnet
  with a deployment and a running bot: pay me (three releases and the
  refund), both cheats refused with the page's sentences, a turns mode job,
  five jobs run in one grouped transaction and shown with their cost per job,
  a settings apply, the three DAO steps, the vesting top up refusal and a
  cancel.
