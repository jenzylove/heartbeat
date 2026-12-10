import { defineConfig } from "vitest/config";

// Devnet tests share one faucet and one chain, so files run one at a time.
export default defineConfig({
  test: { fileParallelism: false },
});
