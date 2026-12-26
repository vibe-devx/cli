// A project's files on the builder's disk (C28-F4-CL-3; hub C28 F4 AC2, AC3 and its path and link abuse cases).
// `pull` writes paths a server named: each is checked first (relative, no `..`, no backslash or NUL), every folder on the
// way is checked with `lstat` (a link anywhere is refused, never followed), and the file is opened with `O_NOFOLLOW`.
// `push` walks the tree: what the platform keeps from the head (the builder's `pushSkipped`) and the root `.gitignore`
// are left out, a path the CLI will not send that the platform would not keep either is refused by name (never dropped),
// a link or any other non-regular file is refused with its path, and the limits are checked on the sizes `lstat` gives,
// before a byte is read.
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

export class TreeError extends Error {
  override name = "TreeError";
}

/** The push limits of D7 (hub C28; the platform refuses the same): packed, unpacked, files, a file. */
export const LIMITS = { packedBytes: 20 * 1024 * 1024, unpackedBytes: 100 * 1024 * 1024, files: 2000, fileBytes: 1024 * 1024 } as const;

const code = (err: unknown) => (err as NodeJS.ErrnoException).code;

/** Why `path` (from a server's answer) is not a safe relative path, or null. */
export function badPath(path: string): string | null {
  if (path === "" || path.length > 1024) return "an empty or too long path";
  if (path.includes("\0") || path.includes("\\")) return "a NUL or a backslash";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "an absolute path";
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return "an empty, . or .. segment";
  // Any case: on a case-insensitive disk `.GIT/hooks/…` is the checkout's own hooks folder.
  const lower = parts.map((p) => p.toLowerCase());
  if (lower[0] === ".kliezer" || lower.includes(".git")) return "a path under .kliezer/ or .git/";
  return null;
}

/** The folders of `path` below `root` exist (made 0755 when missing) and none is a link; `root` itself is the user's. */
function folders(root: string, parts: string[]): string {
  let dir = root;
  for (const p of parts) {
    dir = join(dir, p);
    let st: Stats | undefined;
    try {
      st = lstatSync(dir);
    } catch (err) {
      if (code(err) !== "ENOENT") throw err;
    }
    if (!st) mkdirSync(dir, { mode: 0o755 });
    else if (st.isSymbolicLink()) throw new TreeError(`${dir} is a link; nothing is written through it`);
    else if (!st.isDirectory()) throw new TreeError(`${dir} is not a folder`);
  }
  return dir;
}

/** Writes `data` at `root/path`, refusing a bad path or a link on the way or at the file. */
export function writeInside(root: string, path: string, data: Uint8Array, mode = 0o644): void {
  const why = badPath(path);
  if (why) throw new TreeError(`refusing the path ${JSON.stringify(path)}: ${why}`);
  const parts = path.split("/");
  const file = join(folders(root, parts.slice(0, -1)), parts[parts.length - 1]!);
  let fd: number;
  try {
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | NOFOLLOW, mode);
  } catch (err) {
    if (code(err) === "ELOOP" || code(err) === "EMLINK") throw new TreeError(`${file} is a link; nothing is written through it`);
    throw err;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new TreeError(`${file} is not a regular file`);
    // An existing file keeps its mode through `O_CREAT`: set the head's (both ways), as the umask does not apply here.
    if (process.platform !== "win32") fchmodSync(fd, mode);
    let at = 0;
    while (at < data.length) at += writeSync(fd, data, at);
  } finally {
    closeSync(fd);
  }
}

// ---- the tree push sends ----

/** The builder's `TEMPLATE_OWNED_FILES` (`@builder/template` `src/owned.ts`): a push never writes them, the platform puts
 * the template's copy in their place. */
const TEMPLATE_OWNED = ["src/api/http-backend.js", "src/api/session.js", "src/api/local-backend.js", "src/api/client.js"];

/** What the platform never writes from a push, as the builder's `pushSkipped` (`apps/api/src/push.ts`, over `pushIgnored`
 * in `archive.ts`): `.git/`, `node_modules/`, `.kliezer/` at any depth, a top-level `dist/`, a last segment `.env*` (all
 * case-sensitive), the top-level `.builder/` and `attachments/`, and the template-owned files in any case; and `.packages/`,
 * which it would take: no pull renews that copy. Except the template-owned ones, the platform keeps each from the head. */
export function pushSkipped(path: string): boolean {
  const parts = path.split("/");
  const ignored = parts[0] === "dist" || parts.some((p, i) => p === ".git" || p === "node_modules" || p === ".kliezer" || (i === parts.length - 1 && p.startsWith(".env")));
  const lower = path.toLowerCase();
  return ignored || [".builder", "attachments", ".packages"].includes(parts[0]!) || TEMPLATE_OWNED.some((o) => lower === o || lower.startsWith(`${o}/`));
}

/** Why the CLI will not send `path` although the platform would neither skip nor keep it (so leaving it out would delete
 * it from the new version), or null: the skipped names in another case (on a case-insensitive disk `.ENV` is `.env`)
 * and a `.env*` folder (a secret in `.env.d/` stays on the disk). Named by its first such segment. */
export function refusedPath(path: string): string | null {
  if (pushSkipped(path)) return null;
  const parts = path.split("/");
  const at = parts.findIndex((p, i) => {
    const l = p.toLowerCase();
    return (i === 0 && l === "dist") || l === ".git" || l === "node_modules" || l === ".kliezer" || l.startsWith(".env");
  });
  return at < 0 ? null : parts.slice(0, at + 1).join("/");
}

interface Rule {
  re: RegExp;
  negate: boolean;
  dirOnly: boolean;
}

function globToRegex(glob: string): string {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      const slashAfter = glob[i + 2] === "/";
      re += slashAfter ? "(?:.*/)?" : ".*";
      i += slashAfter ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close < 0) re += "\\[";
      else {
        const body = glob.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\");
        re += `[${body}]`;
        i = close;
      }
    } else if (c === "\\" && i + 1 < glob.length) re += `\\${glob[++i]}`;
    else re += /[.+^${}()|\\/]/.test(c) ? `\\${c}` : c;
  }
  return re;
}

/** The rules of a `.gitignore` (blank lines and `#` comments skipped; `!`, a trailing `/`, `/` anchoring, `*`, `**`, `?`,
 * `[…]`). A path is ignored by the last rule that matches it, and nothing below an ignored folder comes back. */
export function parseGitignore(text: string): Rule[] {
  const rules: Rule[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    } else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.replace(/\/+$/, "");
    if (line === "") continue;
    const anchored = line.includes("/");
    const body = globToRegex(line.replace(/^\//, ""));
    rules.push({ re: new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`), negate, dirOnly });
  }
  return rules;
}

export function ignoredBy(rules: readonly Rule[], path: string, isDir: boolean): boolean {
  let ignored = false;
  for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(path)) ignored = !r.negate;
  return ignored;
}

export interface TreeFile {
  path: string;
  size: number;
  executable: boolean;
}

/** The files `push` sends from `root`, sorted, with the limits checked on their `lstat` sizes. */
export function walkTree(root: string): TreeFile[] {
  let rules: Rule[] = [];
  try {
    const st = lstatSync(join(root, ".gitignore"));
    if (st.isFile()) rules = parseGitignore(readFileSync(join(root, ".gitignore"), "utf8"));
  } catch (err) {
    if (code(err) !== "ENOENT") throw err;
  }
  const files: TreeFile[] = [];
  let total = 0;
  const visit = (rel: string) => {
    const entries = readdirSync(rel ? join(root, rel) : root, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      const st = lstatSync(join(root, path));
      const isDir = st.isDirectory();
      // The builder's rules name files; a folder is judged as a file inside it (`.env.d/` is not a last segment).
      const probe = isDir ? `${path}/-` : path;
      if (pushSkipped(probe) || ignoredBy(rules, path, isDir)) continue;
      const refused = refusedPath(probe);
      if (refused) {
        throw new TreeError(
          `${refused} is not pushed (it may hold a secret or a build, but the platform would not keep it either, so the new version would lose it): rename it, or add it to .gitignore to leave it out on purpose`,
        );
      }
      if (st.isSymbolicLink()) throw new TreeError(`${path} is a link: links are not pushed (replace it with the file, or add it to .gitignore)`);
      if (isDir) {
        visit(path);
        continue;
      }
      if (!st.isFile()) throw new TreeError(`${path} is not a regular file: it cannot be pushed`);
      if (badPath(path)) throw new TreeError(`${path} cannot be pushed: ${badPath(path)}`);
      if (st.size > LIMITS.fileBytes) throw new TreeError(`${path} is ${st.size} bytes, over the ${LIMITS.fileBytes} bytes a pushed file may have`);
      total += st.size;
      files.push({ path, size: st.size, executable: (st.mode & 0o111) !== 0 });
      if (files.length > LIMITS.files) throw new TreeError(`the tree has more than ${LIMITS.files} files to push (add the rest to .gitignore)`);
      if (total > LIMITS.unpackedBytes) throw new TreeError(`the tree is over ${LIMITS.unpackedBytes} bytes to push`);
    }
  };
  visit("");
  return files;
}

/** A tree file's bytes, opened without following a link and checked against the size the walk saw. */
export function readTreeFile(root: string, f: TreeFile): Buffer {
  let fd: number;
  try {
    fd = openSync(join(root, f.path), constants.O_RDONLY | NOFOLLOW);
  } catch (err) {
    if (code(err) === "ELOOP" || code(err) === "EMLINK") throw new TreeError(`${f.path} became a link; nothing was sent`);
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > LIMITS.fileBytes) throw new TreeError(`${f.path} changed while packing; nothing was sent`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
