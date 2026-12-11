// Vite config for the Heartbeat frontend.
//
// Which chain: the shared root ../.env (the project's connection seam) or the
// environment. When INDEXER_URL is set, a local devnet is up: the app talks to
// it through this dev server (/__yaci/indexer and /__yaci/admin), which avoids
// CORS, and reads deployments/devnet.json. Otherwise it is preprod, with the
// judge's own key from frontend/.env.local, and reads deployments/preprod.json.
//
// The deployment is served as a virtual module, read from disk each time it is
// loaded, so a fresh `just bot deploy` shows up on reload. A missing file is
// not an error: the app says the network has no deployment yet.

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const ROOT = resolve(__dirname, "..");
const VIRTUAL = "virtual:heartbeat-deployment";
const RESOLVED = "\0" + VIRTUAL;

function deploymentPlugin(file: string, network: string): Plugin {
  return {
    name: "heartbeat-deployment",
    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : null;
    },
    load(id) {
      if (id !== RESOLVED) return null;
      this.addWatchFile(file);
      let deployment: unknown = null;
      if (existsSync(file)) {
        try {
          deployment = JSON.parse(readFileSync(file, "utf8"));
        } catch {
          deployment = null;
        }
      }
      return `export const network = ${JSON.stringify(network)};\nexport const deployment = ${JSON.stringify(deployment)};\n`;
    },
    configureServer(server) {
      // Reload the page when the deployment file appears or changes.
      server.watcher.add(file);
      const reload = (path: string) => {
        if (resolve(path) !== file) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", reload);
      server.watcher.on("change", reload);
      server.watcher.on("unlink", reload);
    },
  };
}

export default defineConfig(({ mode }) => {
  // The root .env, without the VITE_ prefix rule (process.env wins over it).
  const shared = loadEnv(mode, ROOT, "");
  const indexerUrl = (process.env.INDEXER_URL ?? shared.INDEXER_URL ?? "").trim();
  const adminUrl = (process.env.YACI_ADMIN_URL ?? shared.YACI_ADMIN_URL ?? "").trim() || "http://localhost:10000";
  const devnet = indexerUrl !== "";
  const network = devnet ? "devnet" : "preprod";
  const deploymentFile = resolve(
    process.env.HEARTBEAT_DEPLOYMENT ?? shared.HEARTBEAT_DEPLOYMENT ?? resolve(ROOT, "deployments", `${network}.json`),
  );

  const strip = (prefix: string) => (path: string) => path.slice(prefix.length) || "/";

  return {
    plugins: [
      react(),
      // Mesh's serialization library uses Node's buffer and crypto.
      nodePolyfills({ include: ["buffer", "crypto", "stream", "util", "events", "process"], globals: { Buffer: true, process: true, global: true } }),
      deploymentPlugin(deploymentFile, network),
    ],
    define: {
      __HB_DEVNET__: JSON.stringify(devnet),
    },
    resolve: {
      // The polyfill plugin injects its shims into every file, including the
      // off-chain package's, which lives outside this folder and can not find
      // them on its own.
      alias: Object.fromEntries(
        ["buffer", "global", "process"].map((n) => [
          `vite-plugin-node-polyfills/shims/${n}`,
          resolve(__dirname, "node_modules/vite-plugin-node-polyfills/shims", n),
        ]),
      ),
      // One copy of Mesh for the app and the off-chain library, so the
      // builder, wallets and parts all come from the same classes.
      dedupe: ["@meshsdk/core", "@meshsdk/transaction", "@meshsdk/wallet", "@meshsdk/provider"],
    },
    optimizeDeps: {
      include: ["@meshsdk/core"],
    },
    server: {
      port: 5173,
      proxy: devnet
        ? {
            "/__yaci/indexer": {
              target: indexerUrl.replace(/\/+$/, ""),
              changeOrigin: true,
              rewrite: strip("/__yaci/indexer"),
            },
            "/__yaci/admin": {
              target: adminUrl.replace(/\/+$/, ""),
              changeOrigin: true,
              rewrite: strip("/__yaci/admin"),
            },
          }
        : undefined,
      fs: { allow: [ROOT] },
    },
    build: {
      target: "es2022",
      chunkSizeWarningLimit: 8000,
    },
  };
});
