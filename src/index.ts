#!/usr/bin/env node
// The `kli` bin (also installed as `kliezer`) (C28 D9): one command per file in `src/commands/`. An error prints one line (`--debug` adds the
// stack); both pass through `maskKeys`, so a key never reaches the terminal.
import { readFileSync } from "node:fs";
import { describeError, maskKeys } from "./client.js";
import { defaultContext, type Context } from "./context.js";
import { dev } from "./commands/dev.js";
import { login, readSecret } from "./commands/login.js";
import { logout } from "./commands/logout.js";
import { projects } from "./commands/projects.js";
import { pull } from "./commands/pull.js";
import { push } from "./commands/push.js";
import { whoami } from "./commands/whoami.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const commands: Record<string, (args: string[], ctx: Context) => Promise<void>> = { login, logout, whoami, projects, pull, push, dev };

const USAGE = `kli ${pkg.version}

  kli login [--host <url>]  sign in with a workspace key (or KLIEZER_API_KEY)
  kli logout                remove the stored key
  kli whoami                the workspace, role and key in use
  kli projects              the workspace's projects
  kli pull <project> [dir]  write the project's files into dir (--force: write over files you changed, or into another folder that is not empty)
  kli push [dir]            push the pulled folder's files as a new version
  kli dev [<project> [dir]] run the app locally on the project's backend (pulls it first if needed)

  <project>: a project's id or its name (in any case; in quotes if it has spaces)

  --debug    print the stack of an error
  --version  print the version
`;

const argv = process.argv.slice(2);
const debug = argv.includes("--debug");
const [arg, ...rest] = argv.filter((a) => a !== "--debug");

if (arg === undefined || arg === "--version" || arg === "-v") {
  process.stdout.write(`${pkg.version}\n`);
} else if (arg === "--help" || arg === "-h" || arg === "help") {
  process.stdout.write(USAGE);
} else {
  const command = Object.hasOwn(commands, arg) ? commands[arg] : undefined;
  if (!command) {
    process.stderr.write(`kli: unknown command '${maskKeys(arg)}' (kli --help)\n`);
    process.exitCode = 1;
  } else {
    try {
      await command(rest, defaultContext(readSecret));
    } catch (err) {
      process.stderr.write(`kli: ${describeError(err)}\n`);
      if (debug && err instanceof Error && err.stack) process.stderr.write(`${maskKeys(err.stack)}\n`);
      process.exitCode = 1;
    }
  }
}
