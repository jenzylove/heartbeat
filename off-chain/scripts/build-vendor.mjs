// Compiles the vendored contracts library builders (see
// vendor/contracts-library-meshjs/VENDORED.md) once, with this package's
// TypeScript. Skips when the build is newer than every source file.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const lib = resolve(here, "..", "vendor", "contracts-library-meshjs");
const marker = join(lib, "dist", "index.js");

function newest(dir) {
  let t = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    t = Math.max(t, s.isDirectory() ? newest(p) : s.mtimeMs);
  }
  return t;
}

if (existsSync(marker) && statSync(marker).mtimeMs >= newest(join(lib, "src"))) {
  process.exit(0);
}
const tsc = resolve(here, "..", "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [tsc, "-p", join(lib, "tsconfig.json")], {
  stdio: "inherit",
});
console.log("Built the vendored contracts library.");
