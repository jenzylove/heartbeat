/// <reference types="vite/client" />

declare const __HB_DEVNET__: boolean;

interface ImportMetaEnv {
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_DEMETER_API_KEY?: string;
  readonly VITE_KOIOS_TOKEN?: string;
  readonly VITE_PROVIDER?: string;
}

declare module "virtual:heartbeat-deployment" {
  import type { Deployment } from "heartbeat-off-chain";
  export const network: "devnet" | "preprod";
  export const deployment: Deployment | null;
}
