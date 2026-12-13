// The app's chain settings, from Vite's environment (frontend/.env.local) and
// the deployment the dev server read for this network.

import { deployment, network } from "virtual:heartbeat-deployment";

import type { ProviderChoice } from "./lib/chain";

export type AppConfig = {
  name: "devnet" | "preprod";
  provider: ProviderChoice;
  deployment: typeof deployment;
};

const env = import.meta.env;
const clean = (v: string | undefined) => (v ?? "").trim();

function preprodProvider(): ProviderChoice {
  const projectId = clean(env.VITE_BLOCKFROST_PROJECT_ID);
  const demeter = clean(env.VITE_DEMETER_API_KEY);
  const koiosToken = clean(env.VITE_KOIOS_TOKEN);
  const pick = clean(env.VITE_PROVIDER).toLowerCase();
  // The hosted app: chain reads go through its own relay, so no key is in the page.
  if (pick === "relay") return { kind: "relay", url: `${window.location.origin}/api/chain` };
  if (pick === "koios") return { kind: "koios", token: koiosToken || undefined };
  if (pick === "demeter" && demeter) return { kind: "demeter", key: demeter };
  if (pick === "blockfrost" && projectId) return { kind: "blockfrost", projectId };
  if (projectId) return { kind: "blockfrost", projectId };
  if (demeter) return { kind: "demeter", key: demeter };
  // Koios answers without a key, so the app works with no settings at all.
  return { kind: "koios", token: koiosToken || undefined };
}

export function appConfig(): AppConfig {
  if (__HB_DEVNET__ || network === "devnet") {
    const origin = window.location.origin;
    return {
      name: "devnet",
      provider: { kind: "yaci", url: `${origin}/__yaci/indexer/`, adminUrl: `${origin}/__yaci/admin/` },
      deployment,
    };
  }
  return { name: "preprod", provider: preprodProvider(), deployment };
}
