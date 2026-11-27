// A project's files on the builder's disk (C28-F4-CL-3; hub C28 F4 AC2, AC3 and its path and link abuse cases).
// `pull` writes paths a server named: each is checked first (relative, no `..`, no backslash or NUL), every folder on the
// way is checked with `lstat` (a link anywhere is refused, never followed), and the file is opened with `O_NOFOLLOW`.
// `push` walks the tree: the slice's ignored paths, the template-owned `src/api/` and the root `.gitignore` are left out,
// a link or any other non-regular file is refused with its path, and the limits are checked on the sizes `lstat` gives,
// before a byte is read.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, writeSync, type Stats } from "node:fs";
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
    let at = 0;
    while (at < data.length) at += writeSync(fd, data, at);
  } finally {
    closeSync(fd);
  }
}

// ---- the tree push sends ----

/** The slice's ignored paths (as the builder's `pushIgnored`) and the template-owned `src/api/` (D7). */
export function alwaysIgnored(path: string): boolean {
  // Any case, stricter than the builder's: on a case-insensitive disk `.ENV` is `.env`.
  const parts = path.toLowerCase().split("/");
  if (parts[0] === "dist" || (parts[0] === "src" && parts[1] === "api")) return true;
  // `.env*` folders too, stricter than the builder's (files only): a secret in `.env/` stays on the disk.
  return parts.some((p) => p === ".git" || p === "node_modules" || p === ".kliezer" || p.startsWith(".env"));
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
      if (alwaysIgnored(path) || ignoredBy(rules, path, isDir)) continue;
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
