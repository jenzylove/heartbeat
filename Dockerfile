# The hosted Heartbeat operator: `just bot run` in a container.
#
# It builds the validators from source with the pinned Aiken, so the bot runs
# the exact scripts of this commit, then runs due jobs on preprod forever.
# Settings come from the environment: MNEMONIC (a throwaway operator wallet),
# and optionally DEMETER_API_KEY, BLOCKFROST_PROJECT_ID or KOIOS_TOKEN
# (with none of them it uses Koios's public tier). See off-chain/.env.example.
#
#   docker build -t heartbeat-bot .
#   docker run --env MNEMONIC="..." heartbeat-bot

FROM node:22-bookworm-slim

ARG AIKEN_VERSION=v1.1.24
ARG AIKEN_SHA256=c378acccdaf9533f3375ea623c948d3dcb21f7e8c5ecbb741162c53653470b13
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && curl -fsSL -o /tmp/aiken.tgz "https://github.com/aiken-lang/aiken/releases/download/${AIKEN_VERSION}/aiken-x86_64-unknown-linux-musl.tar.gz" \
 && echo "${AIKEN_SHA256}  /tmp/aiken.tgz" | sha256sum -c - \
 && tar -xzf /tmp/aiken.tgz -C /usr/local/bin --strip-components=1 aiken-x86_64-unknown-linux-musl/aiken \
 && rm /tmp/aiken.tgz \
 && aiken --version \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

RUN cd on-chain && aiken build && mkdir -p ../blueprint && cp -f plutus.json ../blueprint/plutus.json
RUN cd off-chain && npm ci --no-fund --no-audit --loglevel=error && npm run --silent prestart

WORKDIR /app/off-chain
ENV NODE_ENV=production
CMD ["npx", "tsx", "src/cli.ts", "run"]
