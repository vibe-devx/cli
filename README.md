# @kliezer/cli

The KliEzer command line: sign in with a workspace API key, then list, pull, push and run your apps locally.

## Install

Node 20 or later.

```bash
npm install -g @kliezer/cli
```

Or run it without installing: `npx -p @kliezer/cli kli <command>` (the package has two commands, so npx needs the name).

## Sign in

Get a workspace API key from KliEzer, then:

```bash
kli login
```

`login` asks for the key (the input is hidden), checks it and stores it in `~/.config/kliezer/credentials.json`, readable
by you only. In CI, set `KLIEZER_API_KEY` instead; it wins over the stored key (for another host, also set `KLIEZER_HOST`: the stored host is not used). The key is never printed or logged.

## Commands

The command is `kli`; `kliezer` is the same command under its long name.

| Command | What it does |
|---|---|
| `kli login [--host <url>]` | Sign in with a workspace key (or `KLIEZER_API_KEY`) |
| `kli logout` | Remove the stored key |
| `kli whoami` | The workspace, your role, and the key's prefix and expiry |
| `kli projects` | The workspace's projects |
| `kli pull <project> [dir]` | Write the project's files into `dir` (`--force`: write over files you changed, or into another folder that is not empty) |
| `kli push [dir]` | Push the pulled folder's files as a new version; prints the version and the preview link |
| `kli dev [<project> [dir]]` | Run the app locally on the project's backend (pulls it first if needed) |

A second `kli pull` into the same folder removes the files that were deleted in the project, if kli wrote them and you have
not changed them since. It keeps and names the ones you changed or added; delete those yourself, or the next push adds
them back. Files that `.gitignore` names, and others that `kli push` never sends, stay.

A few files are the template's own, the same in every app (such as `src/api/client.js` and `scripts/routes.js`): each
version gets the template's copy, so `kli push` does not send yours. If you changed one, the push names it, as it does
any other file of a pull that you changed and it leaves out (`.env`, or one that `.gitignore` names).

If you changed a file that the pull would write over, `kli pull` changes nothing and lists such files. Copy your changes
elsewhere, then run it again with `--force`, which writes over them and names them. Changes you already pushed do not count. In a folder
that an older version of kli pulled there is no record of what kli wrote, so every file that differs from the project's
is listed, also one you did not change.

`<project>` is a project's id or its name: the whole name, in any case, in quotes if it has spaces
(`kli pull "Shelf one"`). If several projects have the name, `kli` lists their ids and does nothing else. A personal
workspace has no name of its own: `login` and `whoami` call it Personal.

On a terminal `pull` shows how far it is, and says when it waits for the API's rate limit. Piped or in CI it prints
only the result.

`--debug` prints the stack of an error; `--version` prints the version; `--help` the list above.

## Typed API client

The package also ships a typed client for the public API:

```ts
import { createSdk } from "@kliezer/cli/sdk";
```
