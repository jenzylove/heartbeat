// The on-chain blueprint, bundled at build time from ../blueprint/plutus.json
// (see scripts/bundle-blueprint.mjs), and lookups into it.

import { bundledBlueprint } from "./blueprint.generated.js";

export type Blueprint = {
  validators: { title: string; compiledCode: string; hash?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** Compiled code of `<validator>.<purpose>`, e.g. "job.spend". */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const v = blueprint.validators.find(
    (x) => x.title === suffix || x.title.endsWith(`.${suffix}`),
  );
  if (!v) {
    const known = blueprint.validators.map((x) => x.title).join(", ");
    throw new Error(`Validator "${suffix}" not in the blueprint. Found: ${known}`);
  }
  return v.compiledCode;
}

export function bundled(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Run the on-chain build first (`just build` at the root).",
    );
  }
  return bundledBlueprint;
}
