// What a second `kli pull` does to a folder that has changed on both sides (C39-F8-CL-g226, g227), on the fake API: a file
// deleted in the project goes when it is still the one a pull wrote, and everything that is the person's stays.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pull } from "../src/commands/pull.js";
import { push } from "../src/commands/push.js";
import { noteInstall } from "../src/note-install.js";
import { removePulled, sha256 } from "../src/pull-record.js";
import { readTarGz, testContext, type FakeApi } from "./fake-api.js";
import { startProject, state, V1, V2, type ProjectState } from "./fake-project.js";

const V3 = "3".repeat(40);
let tmp: string;
let dir: string;
let api: FakeApi | undefined;
let s: ProjectState;
let pushed: Buffer | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kliezer-record-"));
  dir = join(tmp, "app");
  pushed = undefined;
});
afterEach(async () => {
  await api?.close();
  api = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

/** The project at V1 with `files`, pulled into `dir`; a push lands as V2. */
async function pulledAt(files: Record<string, string>) {
  s = state(files);
  api = await startProject(s, {
    push: ({ seen }) => {
      pushed = seen.body;
      s.files = new Map([...readTarGz(seen.body)].map(([p, f]) => [p, f.data]));
      s.version = V2;
      return { status: 202, json: { operation: "op_1" } };
    },
    getPush: () => ({ json: { state: "done", version: V2, files_changed: 1, preview_url: null, frozen_changed: [], error: null } }),
  });
  await again();
}
/** The project moves to `version` with `files`. */
function head(version: string, files: Record<string, string>) {
  s.version = version;
  s.files = new Map(Object.entries(files).map(([p, d]) => [p, Buffer.from(d)]));
}
async function again(...flags: string[]): Promise<string> {
  const t = testContext(tmp, api!.host);
  await pull(["p_1", "app", ...flags], t.ctx);
  return t.out.join("");
}
const send = () => push(["app"], testContext(tmp, api!.host).ctx);
const read = (path: string) => readFileSync(join(dir, path), "utf8");
const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
const record = () => JSON.parse(read(".kliezer/files.json")) as { pulled: Record<string, string[]>; pushed: Record<string, string[]> };

describe("C39-F8-CL-g226: a file deleted in the project", () => {
  it("goes at the next pull, with the folder it leaves empty, is named, and is not in the next push", async () => {
    await pulledAt({ "a.txt": "a", "src/pages/Old.jsx": "old", "src/App.jsx": "app" });
    head(V2, { "a.txt": "a", "src/App.jsx": "app" });
    expect(await again()).toContain("Removed 1 files that the project no longer has:\n  src/pages/Old.jsx\n");
    expect(existsSync(join(dir, "src/pages"))).toBe(false);
    await send();
    expect([...readTarGz(pushed!).keys()]).toEqual(["a.txt", "src/App.jsx"]);
  });

  it("stays, and is named at every pull, when the person changed it; also with --force", async () => {
    await pulledAt({ "a.txt": "a", "old.txt": "old" });
    write("old.txt", "my work");
    head(V2, { "a.txt": "a" });
    expect(await again()).toMatch(/Kept 1 files that the project no longer has.*\n {2}old\.txt\n/);
    expect(await again("--force")).toContain("Kept 1 files");
    expect(read("old.txt")).toBe("my work");
  });

  it("a file of the person's own stays and is not named", async () => {
    await pulledAt({ "a.txt": "a" });
    write("mine.txt", "mine");
    head(V2, { "a.txt": "a2" });
    const out = await again();
    expect(out).not.toMatch(/Kept|Removed/);
    expect(read("mine.txt")).toBe("mine");
  });

  it("a file the person made and pushed is theirs: kept and named when the project drops it", async () => {
    await pulledAt({ "a.txt": "a" });
    write("mine.txt", "mine");
    await send();
    head(V3, { "a.txt": "a" });
    expect(await again()).toMatch(/Kept 1 files.*\n {2}mine\.txt\n/);
    expect(read("mine.txt")).toBe("mine");
  });

  it("a pulled file is still removed after a push that sent it unchanged", async () => {
    await pulledAt({ "a.txt": "a", "old.txt": "old" });
    write("a.txt", "a2");
    await send();
    head(V3, { "a.txt": "a2" });
    await again();
    expect(existsSync(join(dir, "old.txt"))).toBe(false);
  });

  it("a file the person deleted and made again after a push is their own", async () => {
    await pulledAt({ "a.txt": "a", "old.txt": "old" });
    rmSync(join(dir, "old.txt"));
    await send();
    write("old.txt", "old");
    await again();
    expect(read("old.txt")).toBe("old");
  });

  it("an ignored file stays: by the folder's .gitignore, the new version's, or push's own list", async () => {
    await pulledAt({ "a.txt": "a", "mine.log": "1", "data/x.csv": "2", ".env.example": "3" });
    write(".gitignore", "*.log\ndata/\n");
    head(V2, { "a.txt": "a" });
    await again();
    expect(["mine.log", "data/x.csv", ".env.example"].map(read)).toEqual(["1", "2", "3"]);
  });

  it("C48-F7-CL-1: attachments/ and .packages/ that an earlier kli pulled stay as they are, and are not called removed", async () => {
    const online = { "attachments/b.txt": "4", ".packages/package.json": "5" };
    await pulledAt({ "a.txt": "a", ...online });
    const { pulled, ...rest } = JSON.parse(read(".kliezer/files.json")) as { pulled: Record<string, string[]> };
    for (const [path, text] of Object.entries(online)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      write(path, text);
      pulled[path] = [sha256(Buffer.from(text))];
    }
    write(".kliezer/files.json", JSON.stringify({ ...rest, pulled }));
    expect(await again()).not.toMatch(/Removed|Kept|Wrote over/);
    expect(Object.keys(online).map(read)).toEqual(["4", "5"]);
  });

  it("an ignored file stays when only the new version's .gitignore names it", async () => {
    await pulledAt({ "a.txt": "a", "x.log": "1" });
    head(V2, { "a.txt": "a", ".gitignore": "*.log\n" });
    await again();
    expect(read("x.log")).toBe("1");
  });

  it("renamed in case only: the file is there under the new name, on either kind of disk", async () => {
    await pulledAt({ "src/old.jsx": "x" });
    head(V2, { "src/Old.jsx": "x" });
    await again();
    expect(readdirSync(join(dir, "src"))).toEqual(["Old.jsx"]);
  });

  it("a file that became a folder in the project is replaced", async () => {
    await pulledAt({ a: "x" });
    head(V2, { "a/b.txt": "y" });
    await again();
    expect(read("a/b.txt")).toBe("y");
  });

  it("a .gitignore pattern that cannot be read does not stop a pull; then nothing is removed", async () => {
    await pulledAt({ "a.txt": "a", "old.txt": "old", ".gitignore": "[a-Z]*.log\n" });
    head(V2, { "a.txt": "a2", ".gitignore": "[a-Z]*.log\n" });
    await again();
    expect([read("a.txt"), read("old.txt")]).toEqual(["a2", "old"]);
  });

  it("a push that landed keeps its version when the record cannot be written, and says so", async () => {
    await pulledAt({ "a.txt": "a" });
    rmSync(join(dir, ".kliezer/files.json"));
    mkdirSync(join(dir, ".kliezer/files.json"));
    const t = testContext(tmp, api!.host);
    await push(["app"], t.ctx);
    expect(read(".kliezer/project.json")).toContain(V2);
    expect(t.err.join("")).toContain("The push landed, but .kliezer/files.json could not be written");
  });

  it("a changed file that became a folder in the project stops the pull and is named; --force replaces it", async () => {
    await pulledAt({ a: "x", "z.txt": "z" });
    write("a", "mine");
    head(V2, { "a/b.txt": "y", "a/c.txt": "c", "z.txt": "z2" });
    await expect(again()).rejects.toThrow(/you changed these files.*nothing was changed:\n {2}a\nCopy/);
    expect([read("a"), read("z.txt")]).toEqual(["mine", "z"]);
    expect(await again("--force")).toMatch(/files into .*\nWrote over 1 files.*\n {2}a\n$/);
    expect([read("a/b.txt"), read("a/c.txt")]).toEqual(["y", "c"]);
  });

  it("a file the person made and pushed that became a folder in the project is replaced: the project has their bytes", async () => {
    await pulledAt({ "z.txt": "z" });
    write("a", "mine");
    await send();
    head(V3, { "a/b.txt": "y", "z.txt": "z" });
    expect(await again()).not.toMatch(/Kept|Wrote over/);
    expect(read("a/b.txt")).toBe("y");
  });

  it("a folder that became a file in the project is replaced when only pulled files were in it", async () => {
    await pulledAt({ "d/x.txt": "x", "d/e/y.txt": "y" });
    head(V2, { d: "file" });
    await again();
    expect(read("d")).toBe("file");
  });

  it("a folder that became a file in the project refuses the pull while a file of the person's is in it", async () => {
    await pulledAt({ "d/x.txt": "x" });
    write("d/mine.txt", "mine");
    head(V2, { d: "file" });
    await expect(again("--force")).rejects.toThrow(/d is not a regular file; nothing was changed/);
    expect([read("d/x.txt"), read("d/mine.txt")]).toEqual(["x", "mine"]);
  });

  it("a pulled file pushed under a name in another case is still the project's", async () => {
    await pulledAt({ "a.txt": "a", "File.txt": "f" });
    renameSync(join(dir, "File.txt"), join(dir, "file.txt"));
    await send();
    expect(record().pulled).toHaveProperty("file.txt");
    head(V3, { "a.txt": "a" });
    expect(await again()).toContain("Removed 1 files");
    expect(readdirSync(dir)).not.toContain("file.txt");
  });

  it("a copy the person pushed beside a pulled file, under a name in another case, is theirs", async (t) => {
    await pulledAt({ "File.txt": "f" });
    if (existsSync(join(dir, "file.txt"))) return t.skip(); // the disk ignores case
    write("file.txt", "f");
    await send();
    expect([Object.keys(record().pulled), Object.keys(record().pushed)]).toEqual([["File.txt"], ["file.txt"]]);
  });

  it("a file in a folder's place that is saved while the pull runs is kept, and the pull stops", async () => {
    await pulledAt({ "z.txt": "z" });
    write("a", "mine");
    await send();
    head(V3, { "a/b.txt": "y", "z.txt": "z2" });
    const t = testContext(tmp, api!.host);
    t.ctx.status = (text) => void (text.includes("writing") && write("a", "saved just now"));
    await expect(pull(["p_1", "app"], t.ctx)).rejects.toThrow("a was changed while the pull ran; it is kept: pull again");
    expect([read("a"), read("z.txt")]).toEqual(["saved just now", "z"]);
  });

  it("a planned file that changed after the plan is not removed", async () => {
    await pulledAt({ "old.txt": "old" });
    write("old.txt", "saved just now");
    expect(removePulled(dir, "old.txt", [sha256(Buffer.from("old"))])).toBe(false);
    expect(read("old.txt")).toBe("saved just now");
  });

  it("a link put on the way is not followed: the file outside stays", async () => {
    await pulledAt({ "a.txt": "a", "src/old.txt": "old" });
    const outside = join(tmp, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "old.txt"), "old");
    rmSync(join(dir, "src"), { recursive: true });
    symlinkSync(outside, join(dir, "src"));
    head(V2, { "a.txt": "a" });
    await again();
    expect(readdirSync(outside)).toEqual(["old.txt"]);
  });

  it("a link where a file of the version goes refuses the pull before anything changes", async () => {
    await pulledAt({ "a.txt": "a", "b.txt": "b", "old.txt": "old" });
    rmSync(join(dir, "b.txt"));
    symlinkSync(join(tmp, "target"), join(dir, "b.txt"));
    head(V2, { "a.txt": "a2", "b.txt": "b" });
    await expect(again()).rejects.toThrow(/b\.txt is a link/);
    expect([read("a.txt"), read("old.txt")]).toEqual(["a", "old"]);
  });

  it("a record that names a path outside the folder is not used", async () => {
    await pulledAt({ "a.txt": "a" });
    writeFileSync(join(tmp, "victim.txt"), "v");
    const r = record();
    r.pulled["../victim.txt"] = [sha256(Buffer.from("v"))];
    write(".kliezer/files.json", JSON.stringify(r));
    expect(await again()).toContain("no record of the files kli wrote");
    expect(existsSync(join(tmp, "victim.txt"))).toBe(true);
  });

  it("a folder an older kli pulled (no record): nothing is removed and the pull says so; the next one has a record", async () => {
    await pulledAt({ "a.txt": "a", "old.txt": "old" });
    rmSync(join(dir, ".kliezer/files.json"));
    head(V2, { "a.txt": "a" });
    expect(await again()).toContain("no record of the files kli wrote");
    expect(read("old.txt")).toBe("old");
    expect(await again()).not.toContain("no record");
  });

  it.runIf(process.platform !== "win32")("a pull cut off half way: the next one still removes what kli wrote, old and new", async () => {
    await pulledAt({ "a.txt": "a", "z.txt": "z" });
    chmodSync(join(dir, "z.txt"), 0o444); // the write of z.txt fails, after new.txt's and a.txt's
    head(V2, { "new.txt": "new", "a.txt": "a2", "z.txt": "z2" });
    await expect(again()).rejects.toThrow(/EACCES/);
    expect([read("new.txt"), read("a.txt"), read("z.txt")]).toEqual(["new", "a2", "z"]);
    expect(read(".kliezer/project.json")).toContain(V1);
    head(V3, { "b.txt": "b" });
    expect(await again()).toContain("Removed 3 files");
    expect(readdirSync(dir).sort()).toEqual([".kliezer", "b.txt"]);
    expect(Object.keys(record().pulled)).toEqual(["b.txt"]);
  });
});

describe("C39-F8-CL-g227: a file the person changed", () => {
  it("stops the pull before anything changes and names every such file, a new one of theirs too; --force goes on", async () => {
    await pulledAt({ "a.txt": "a", "b.txt": "b", "c.txt": "c", "old.txt": "old" });
    write("b.txt", "my b");
    write("new.txt", "my new");
    const before = record();
    head(V2, { "a.txt": "a2", "b.txt": "b2", "c.txt": "c", "new.txt": "theirs" });
    await expect(again()).rejects.toThrow(/you changed these files.*nothing was changed:\n {2}b\.txt\n {2}new\.txt\nCopy/);
    expect(["a.txt", "b.txt", "new.txt", "old.txt"].map(read)).toEqual(["a", "my b", "my new", "old"]);
    expect(record()).toEqual(before);
    expect(read(".kliezer/project.json")).toContain(V1);
    expect(await again("--force")).toContain("Wrote over 2 files with changes of your own, or that kli did not write:\n  b.txt\n  new.txt\n");
    expect(["a.txt", "b.txt", "new.txt"].map(read)).toEqual(["a2", "b2", "theirs"]);
    expect(existsSync(join(dir, "old.txt"))).toBe(false);
  });

  it("the same change on both sides, or a change already pushed, does not stop it", async () => {
    await pulledAt({ "a.txt": "a", "b.txt": "b" });
    write("a.txt", "a2");
    head(V2, { "a.txt": "a2", "b.txt": "b" });
    await again();
    write("b.txt", "b2");
    await send();
    head(V3, { "a.txt": "a2", "b.txt": "b3" });
    await again();
    expect(read("b.txt")).toBe("b3");
  });

  it("a folder an older kli pulled: every file that differs stops it, also one nobody changed here", async () => {
    await pulledAt({ "a.txt": "a", "b.txt": "b" });
    rmSync(join(dir, ".kliezer/files.json"));
    head(V2, { "a.txt": "a2", "b.txt": "b" });
    await expect(again()).rejects.toThrow(/no record of the files kli wrote.*\n {2}a\.txt\nCopy/);
    expect(read("a.txt")).toBe("a");
    await again("--force");
    expect(read("a.txt")).toBe("a2");
  });

  it("a lock file that dev's npm install rewrote is not the person's change; one they changed before is", async () => {
    await pulledAt({ "package.json": "{}", "package-lock.json": "lock" });
    const owner = { project_id: "p_1", host: api!.host };
    let done = noteInstall(dir, owner);
    write("package-lock.json", "npm's");
    done();
    head(V2, { "package.json": "{}", "package-lock.json": "lock2" });
    await again();
    expect(read("package-lock.json")).toBe("lock2");
    write("package.json", "mine");
    done = noteInstall(dir, owner);
    write("package-lock.json", "with my dependency");
    done();
    head(V3, { "package.json": "{}", "package-lock.json": "lock3" });
    await expect(again()).rejects.toThrow(/changed:\n {2}package-lock\.json\n {2}package\.json\nCopy|changed:\n {2}package\.json\n {2}package-lock\.json\nCopy/);
  });

  it("an edited file renamed in case only in the project is not lost", async () => {
    await pulledAt({ "old.jsx": "x" });
    write("old.jsx", "mine");
    head(V2, { "Old.jsx": "x" });
    await again().catch((err: Error) => expect(err.message).toContain("Old.jsx")); // one file on a case-insensitive disk
    expect(read("old.jsx")).toBe("mine");
  });

  it.runIf(process.platform !== "win32")("after a pull cut off half way only the person's change stops the next one", async () => {
    await pulledAt({ "a.txt": "a", "m.txt": "m", "z.txt": "z" });
    chmodSync(join(dir, "z.txt"), 0o444);
    head(V2, { "a.txt": "a2", "m.txt": "m2", "z.txt": "z2" });
    await expect(again()).rejects.toThrow(/EACCES/);
    chmodSync(join(dir, "z.txt"), 0o644);
    write("m.txt", "mine");
    head(V3, { "a.txt": "a3", "m.txt": "m3", "z.txt": "z3" });
    await expect(again()).rejects.toThrow(/changed:\n {2}m\.txt\nCopy/);
  });
});
