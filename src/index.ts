#!/usr/bin/env node
// The `kliezer` bin (C28 D9). Commands arrive one per file in `src/commands/` (C28-F4-CL-2 and later); until then it prints
// the package version.
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const [arg] = process.argv.slice(2);
if (arg === undefined || arg === "--version" || arg === "-v") {
  process.stdout.write(`${pkg.version}\n`);
} else {
  process.stderr.write(`kliezer: unknown command '${arg}'\n`);
  process.exitCode = 1;
}
