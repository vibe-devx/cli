# @kliezer/cli

The KliEzer command line: sign in with a workspace API key, then list, pull, push and run your apps locally.

## Install

Node 20 or later.

```bash
npm install -g @kliezer/cli
```

Or run it without installing: `npx @kliezer/cli <command>`.

## Sign in

Get a workspace API key from KliEzer, then:

```bash
kliezer login
```

`login` asks for the key (the input is hidden), checks it and stores it in `~/.config/kliezer/credentials.json`, readable
by you only. In CI, set `KLIEZER_API_KEY` instead; it wins over the stored key. The key is never printed or logged.

## Commands

| Command | What it does |
|---|---|
| `kliezer login [--host <url>]` | Sign in with a workspace key (or `KLIEZER_API_KEY`) |
| `kliezer logout` | Remove the stored key |
| `kliezer whoami` | The workspace, your role, and the key's prefix and expiry |
| `kliezer projects` | The workspace's projects |
| `kliezer pull <project> [dir]` | Write the project's files into `dir` (`--force`: into a folder that is not empty) |
| `kliezer push [dir]` | Push the pulled folder's files as a new version; prints the version and the preview link |
| `kliezer dev [<project> [dir]]` | Run the app locally on the project's backend (pulls it first if needed) |

`--debug` prints the stack of an error; `--version` prints the version; `--help` the list above.

## Typed API client

The package also ships a typed client for the public API:

```ts
import { createSdk } from "@kliezer/cli/sdk";
```
