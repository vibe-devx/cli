// `kliezer push` (C28-F4-CL-3; hub C28 F4 AC3, F3's contract slice, the push abuse cases) against the fake API: the tar.gz
// it sends (read back independently, `readTarGz`), the ignore rules, links and limits refused before anything is sent,
// one Idempotency-Key per push across retries, the polled answers, and `base_version` moving only on `done`.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeError } from "../src/client.js";
import { pull } from "../src/commands/pull.js";
import { POLL_LIMIT_MS, push } from "../src/commands/push.js";
import { readProjectFile, writeProjectFile } from "../src/project-file.js";
import { ZIP_ENTRY_MAX } from "../src/pull-project.js";
import { sha256 } from "../src/pull-record.js";
import { TEMPLATE_OWNED } from "../src/template-owned.js";
import { readTarGz, testContext, type Answer, type FakeApi, type Handler, type Seen } from "./fake-api.js";
import { startProject, state, V1, V2 } from "./fake-project.js";

let tmp: string;
let dir: string;
let api: FakeApi | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kliezer-push-"));
  dir = join(tmp, "app");
  mkdirSync(dir);
});
afterEach(async () => {
  await api?.close();
  api = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

function put(files: Record<string, string | Buffer>) {
  for (const [p, d] of Object.entries(files)) {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), d);
  }
}

const done = (over: Record<string, unknown> = {}): Answer => ({
  json: { state: "done", version: V2, files_changed: 1, preview_url: "https://p-1.preview.kliezer.app/", frozen_changed: [], error: null, ...over },
});
const failed = (error: Record<string, unknown>): Answer => ({
  json: { state: "failed", version: null, files_changed: null, preview_url: null, frozen_changed: [], error },
});
const running: Answer = { json: { state: "running", version: null, files_changed: null, preview_url: null, frozen_changed: [], error: null } };

/** The fake with push handlers: the POST answers `post` in turn (then 202), the GET answers `polls` in turn. */
async function startPush(opts: { post?: Answer[]; polls?: Answer[] } = {}) {
  const posts = [...(opts.post ?? [])];
  const polls = [...(opts.polls ?? [running, done()])];
  const handlers: Record<string, Handler> = {
    push: () => posts.shift() ?? { status: 202, json: { operation: "op_1" } },
    getPush: ({ params }) => (params.operation === "op_1" ? (polls.length > 1 ? polls.shift()! : polls[0]!) : { status: 404, json: { message: "no op" } }),
  };
  api = await startProject(state({}), handlers);
  writeProjectFile(dir, { project_id: "p_1", base_version: V1, host: api.host });
  return api;
}

const pushes = () => api!.seen.filter((s) => s.method === "POST");
const sent = (s: Seen) => readTarGz(s.body);
const base = () => readProjectFile(dir)!.base_version;

describe("push", () => {
  it("AC3: sends the tree as application/gzip with base, polls to done, prints the version, preview and frozen paths, and moves base_version", async () => {
    put({ "index.html": "<html/>", "src/App.jsx": "export default 2;\n", "scripts/run.sh": "#!/bin/sh\n" });
    await startPush({ polls: [running, running, done({ frozen_changed: ["src/theme.css"] })] });
    const t = testContext(tmp, api!.host);
    await push(["app"], t.ctx);

    const [post] = pushes();
    expect(post!.url).toBe(`/api/v1/projects/p_1/push?base=${V1}`);
    expect(post!.headers["content-type"]).toBe("application/gzip");
    expect(post!.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    const tar = sent(post!);
    expect([...tar.keys()]).toEqual(["index.html", "scripts/run.sh", "src/App.jsx"]);
    expect(tar.get("src/App.jsx")!.data.toString()).toBe("export default 2;\n");
    expect(tar.get("index.html")!.type).toBe("0");

    expect(api!.seen.filter((s) => s.method === "GET").map((s) => s.url)).toEqual(Array(3).fill("/api/v1/projects/p_1/push/op_1"));
    expect(t.sleeps).toEqual([2000, 2000]);
    const out = t.out.join("");
    expect(out).toContain(`Pushed version ${V2.slice(0, 7)} (1 files changed)`);
    expect(out).toContain("Preview: https://p-1.preview.kliezer.app/");
    expect(out).toContain("Changed files the agent keeps frozen:\n  src/theme.css");
    expect(base()).toBe(V2);
  });

  it("keeps the executable bit and writes a pax path for a name over 100 bytes", async () => {
    const long = `src/${"d".repeat(90)}/${"f".repeat(40)}.jsx`;
    put({ [long]: "x", "run.sh": "#!/bin/sh\n" });
    const { chmodSync } = await import("node:fs");
    chmodSync(join(dir, "run.sh"), 0o755);
    await startPush();
    await push(["app"], testContext(tmp, api!.host).ctx);
    const tar = sent(pushes()[0]!);
    expect(tar.get(long)!.data.toString()).toBe("x");
    expect(tar.get("run.sh")!.mode).toBe(0o755);
    expect(tar.get(long)!.mode).toBe(0o644);
  });

  it("leaves out exactly what the platform keeps from the head (the builder's pushSkipped) and the root .gitignore's", async () => {
    put({
      "src/App.jsx": "a",
      "node_modules/x/index.js": "x",
      "src/node_modules/y.js": "y",
      ".git/config": "c",
      "dist/index.js": "d",
      "src/dist/keep.js": "sent: only the root dist/ is the build",
      ".env": "SECRET=1",
      ".env.local": "SECRET=2",
      "config/.env.production": "SECRET=3",
      ".builder/state.json": "the builder's own",
      "attachments/brief.pdf": "the client's raw file",
      ".packages/package-lock.json": "the package layer",
      "src/api/http-backend.js": "template-owned: the platform puts the template's copy",
      "src/api/extra.js": "sent: not template-owned",
      "debug.log": "l",
      "src/keep.log": "kept by !",
      "tmp/scratch.txt": "t",
      "src/tmp/kept.txt": "anchored /tmp/ only at the root",
      "build/out.txt": "b",
      ".gitignore": "# comment\n*.log\n!src/keep.log\n/tmp/\nbuild/\n",
    });
    await startPush();
    await push(["app"], testContext(tmp, api!.host).ctx);
    expect([...sent(pushes()[0]!).keys()].sort()).toEqual([".gitignore", "src/App.jsx", "src/api/extra.js", "src/dist/keep.js", "src/keep.log", "src/tmp/kept.txt"]);
  });

  describe("carry-in (avi-devx P3 on cli#4): a path the CLI will not send and the platform would not keep is refused by name", () => {
    // Each would be neither sent nor kept from the head, so the new version would lose it: never a silent drop.
    const cases: Array<[path: string, named: string]> = [
      [".envs/secrets.txt", ".envs"],
      ["config/.env.d/key.txt", "config/.env.d"],
      [".ENV", ".ENV"],
      [".Env.prod", ".Env.prod"],
      ["Dist/x.js", "Dist"],
      ["lib/NODE_MODULES/z.js", "lib/NODE_MODULES"],
      ["src/.GIT/x", "src/.GIT"],
      ["src/.Kliezer/x", "src/.Kliezer"], // not at the root: on a case-insensitive disk that is the project file's own folder
    ];
    for (const [path, named] of cases) {
      it(`${path}: refused as ${named}, nothing sent`, async () => {
        put({ "a.txt": "a", [path]: "s" });
        await startPush();
        await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow(`${named} is not pushed`);
        await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("add it to .gitignore");
        expect(pushes()).toEqual([]);
      });
    }

    it("the same path listed in .gitignore is left out (the builder's choice), and the push goes on", async () => {
      put({ "a.txt": "a", ".envs/secrets.txt": "s", "Dist/x.js": "d", ".gitignore": ".envs/\nDist/\n" });
      await startPush();
      await push(["app"], testContext(tmp, api!.host).ctx);
      expect([...sent(pushes()[0]!).keys()]).toEqual([".gitignore", "a.txt"]);
    });

    it("a template-owned file in another case is skipped as the platform does (it puts the template's copy)", async () => {
      put({ "a.txt": "a", "SRC/API/client.js": "t", "SRC/API/mine.js": "m" });
      await startPush();
      await push(["app"], testContext(tmp, api!.host).ctx);
      expect([...sent(pushes()[0]!).keys()]).toEqual(["SRC/API/mine.js", "a.txt"]);
    });
  });

  describe("abuse: refused before anything is sent", () => {
    it("a link to a file outside the project", async () => {
      put({ "a.txt": "a" });
      symlinkSync("/etc/passwd", join(dir, "passwd"));
      await startPush();
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("passwd is a link: links are not pushed");
      expect(pushes()).toEqual([]);
    });

    it("a folder that is a link", async () => {
      mkdirSync(join(tmp, "elsewhere"));
      writeFileSync(join(tmp, "elsewhere/secret.txt"), "s");
      mkdirSync(join(dir, "src"));
      symlinkSync(join(tmp, "elsewhere"), join(dir, "src/lib"));
      await startPush();
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("src/lib is a link");
      expect(pushes()).toEqual([]);
    });

    it("a link inside an ignored folder (node_modules/.bin) is fine", async () => {
      put({ "a.txt": "a", "node_modules/x/cli.js": "x" });
      mkdirSync(join(dir, "node_modules/.bin"));
      symlinkSync("../x/cli.js", join(dir, "node_modules/.bin/x"));
      await startPush();
      await push(["app"], testContext(tmp, api!.host).ctx);
      expect([...sent(pushes()[0]!).keys()]).toEqual(["a.txt"]);
    });

    it("a folder that is not a pulled project (the home folder) is refused with nothing read or sent", async () => {
      await startPush();
      const home = join(tmp, "home");
      mkdirSync(home);
      writeFileSync(join(home, "huge.bin"), randomBytes(2 * 1024 * 1024));
      await expect(push(["home"], testContext(tmp, api!.host).ctx)).rejects.toThrow("is not a pulled project (no .kliezer/project.json): run kli pull <project> first");
      expect(api!.seen).toEqual([]);
    });

    it("a file over 1 MB", async () => {
      put({ "big.bin": randomBytes(1024 * 1024 + 1) });
      await startPush();
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("big.bin is 1048577 bytes, over the 1048576");
      expect(api!.seen).toEqual([]);
    });

    it("more than 2,000 files", async () => {
      mkdirSync(join(dir, "many"));
      for (let i = 0; i <= 2000; i++) writeFileSync(join(dir, "many", `${i}.txt`), "");
      await startPush();
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("more than 2000 files");
      expect(api!.seen).toEqual([]);
    });

    it("Codex P3: an unpacked tree over 100 MB (each file within 1 MB, under 2,000 files)", async () => {
      mkdirSync(join(dir, "media"));
      const mb = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 101; i++) writeFileSync(join(dir, "media", `${i}.bin`), mb);
      await startPush();
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("the tree is over 104857600 bytes to push");
      expect(api!.seen).toEqual([]);
    });

    it("a packed tree over 20 MB", async () => {
      mkdirSync(join(dir, "media"));
      for (let i = 0; i < 21; i++) writeFileSync(join(dir, "media", `${i}.bin`), randomBytes(1024 * 1024 - 1024));
      await startPush();
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow(/over the 20971520 a push may send; nothing was sent/);
      expect(api!.seen).toEqual([]);
    });

    it("a project file naming another API host: the key is not sent there", async () => {
      put({ "a.txt": "a" });
      await startPush();
      writeProjectFile(dir, { project_id: "p_1", base_version: V1, host: "https://evil.example" });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("the key is not sent there");
      expect(api!.seen).toEqual([]);
    });

    it("a .kliezer/project.json that is a link", async () => {
      put({ "a.txt": "a", "elsewhere.json": "{}" });
      await startPush();
      unlinkSync(join(dir, ".kliezer/project.json"));
      symlinkSync(join(dir, "elsewhere.json"), join(dir, ".kliezer/project.json"));
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("is a link");
    });
  });

  describe("the answers", () => {
    it("stale_base: says to pull, stops, base_version unchanged", async () => {
      put({ "a.txt": "a" });
      await startPush({ polls: [failed({ code: "stale_base", message: "The project has a newer version.", head: V2 })] });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow(`newer version (${V2.slice(0, 7)}) than this folder: run kli pull p_1`);
      expect(base()).toBe(V1);
    });

    it("checks_failed: prints each check and the failed one's output", async () => {
      put({ "a.txt": "a" });
      await startPush({
        polls: [failed({ code: "checks_failed", message: "Checks failed.", checks: [{ name: "schema", ok: true, output: "" }, { name: "build", ok: false, output: "src/App.jsx:3 Unexpected token\n\u001b[31mred\u001b[0m" }] })],
      });
      const err = await push(["app"], testContext(tmp, api!.host).ctx).catch((e: Error) => e);
      expect((err as Error).message).toBe("Checks failed. (checks_failed). No version was made:\n  ok     schema\n  FAILED build\n      src/App.jsx:3 Unexpected token\n      [31mred[0m");
      expect(base()).toBe(V1);
    });

    it("schema_change_needs_agent: names the changes and the editor link", async () => {
      put({ "a.txt": "a" });
      await startPush({
        polls: [failed({ code: "schema_change_needs_agent", message: "This push changes data.", changes: [{ entity: "Order", field: "total", kind: "retyped" }, { entity: "Coupon", field: null, kind: "removed" }] })],
      });
      const err = (await push(["app"], testContext(tmp, api!.host).ctx).catch((e: Error) => e)) as Error;
      expect(err.message).toContain("  Order.total: retyped\n  Coupon: removed\n");
      expect(err.message).toContain(`Ask the agent for this change in the editor: ${api!.host}/projects/p_1`);
    });

    it("activation_failed names the step; another failed code prints its message", async () => {
      put({ "a.txt": "a" });
      await startPush({ polls: [failed({ code: "activation_failed", step: "schemas", message: "The pushed build could not go live." })] });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("at the step schemas");
      await api!.close();
      await startPush({ polls: [failed({ code: "something_new", message: "Odd." })] });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("Odd. (something_new)");
      expect(base()).toBe(V1);
    });

    it("C50-F3-CL-1: a push refused with a code the CLI has never seen shows the server's message; base_version unchanged", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ status: 409, json: { code: "never_seen_before", message: "The shelf is full." } }] });
      const err = await push(["app"], testContext(tmp, api!.host).ctx).catch((e: unknown) => e);
      expect(describeError(err)).toBe("The shelf is full. (never_seen_before)");
      expect(base()).toBe(V1);
    });

    it("409 in_progress: waits Retry-After and sends again with the same Idempotency-Key", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ status: 409, json: { code: "in_progress", message: "Still running." }, headers: { "retry-after": "3" } }] });
      const t = testContext(tmp, api!.host);
      await push(["app"], t.ctx);
      const [a, b] = pushes();
      expect(b).toBeDefined();
      expect(a!.headers["idempotency-key"]).toBe(b!.headers["idempotency-key"]);
      expect(a!.body.equals(b!.body)).toBe(true);
      expect(t.sleeps[0]).toBe(3000);
      expect(base()).toBe(V2);
    });

    it("422 idempotency_mismatch: nothing pushed, says to run push again", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ status: 422, json: { code: "idempotency_mismatch", message: "Another request used this key." } }] });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("Nothing was pushed; run kli push again");
      expect(base()).toBe(V1);
    });

    it("409 busy at once", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ status: 409, json: { code: "busy", message: "The project is busy." } }] });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("holds the project: wait for it");
    });

    it("a refusal that is not the push's own keeps the client's hint (403 forbidden_role)", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ status: 403, json: { code: "forbidden_role", message: "Not allowed.", least: "editor" } }] });
      const err = await push(["app"], testContext(tmp, api!.host).ctx).catch((e: unknown) => e);
      expect(describeError(err)).toContain("This needs the editor role or higher.");
    });

    it("stops waiting after the poll limit (a faked clock), base_version unchanged", async () => {
      put({ "a.txt": "a" });
      await startPush({ polls: [running] });
      let now = 0;
      const t = testContext(tmp, api!.host, { now: () => now });
      t.ctx.sleep = async (ms) => void (now += ms);
      await expect(push(["app"], t.ctx)).rejects.toThrow("the push still runs after 30 minutes");
      expect(now).toBeGreaterThanOrEqual(POLL_LIMIT_MS - 2000);
      expect(base()).toBe(V1);
    });
  });

  describe("Fails safely: the network drops mid-push", () => {
    it("Codex P2: the 202's body cut after its headers is sent again with the same key", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ cut: true }] });
      await push(["app"], testContext(tmp, api!.host).ctx);
      const [a, b] = pushes();
      expect(b).toBeDefined();
      expect(a!.headers["idempotency-key"]).toBe(b!.headers["idempotency-key"]);
      expect(base()).toBe(V2);
    });

    it("a dropped answer is sent again with the same key; the platform's replay finishes it", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ drop: true }] });
      const t = testContext(tmp, api!.host);
      await push(["app"], t.ctx);
      const [a, b] = pushes();
      expect(a!.headers["idempotency-key"]).toBe(b!.headers["idempotency-key"]);
      expect(base()).toBe(V2);
    });

    it("every try dropped: base_version unchanged; the next push gets stale_base (it had landed) and says to pull", async () => {
      put({ "a.txt": "a" });
      await startPush({ post: [{ drop: true }, { drop: true }, { drop: true }, { drop: true }] });
      const first = await push(["app"], testContext(tmp, api!.host).ctx).catch((e: Error) => e);
      expect((first as Error).message).toContain(".kliezer/project.json is unchanged: push again");
      expect(pushes()).toHaveLength(4);
      expect(new Set(pushes().map((s) => s.headers["idempotency-key"])).size).toBe(1);
      expect(base()).toBe(V1);

      await api!.close();
      await startPush({ polls: [failed({ code: "stale_base", message: "The project has a newer version.", head: V2 })] });
      await expect(push(["app"], testContext(tmp, api!.host).ctx)).rejects.toThrow("run kli pull p_1");
      expect(base()).toBe(V1);
    });
  });
});

describe("round trip on the fake server", () => {
  it("pull, edit, add, delete, push sends exactly the changed tree", async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff]);
    const s = state({ "index.html": "<html/>", "src/App.jsx": "v1", "src/old.jsx": "old", "public/logo.png": PNG, "src/api/http-backend.js": "template", "src/api/extra.js": "mine" }, ["public/logo.png"]);
    let body: Buffer | undefined;
    api = await startProject(s, {
      push: ({ seen }) => ((body = seen.body), { status: 202, json: { operation: "op_1" } }),
      getPush: () => done(),
    });
    await pull(["p_1", "app"], testContext(tmp, api.host).ctx);
    writeFileSync(join(dir, "src/App.jsx"), "v2");
    writeFileSync(join(dir, "src/New.jsx"), "new");
    unlinkSync(join(dir, "src/old.jsx"));
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules/dep.js"), "dep");

    await push(["app"], testContext(tmp, api.host).ctx);
    const tar = readTarGz(body!);
    expect(Object.fromEntries([...tar].map(([p, f]) => [p, f.data.toString("latin1")]))).toEqual({
      "index.html": "<html/>",
      "public/logo.png": PNG.toString("latin1"),
      "src/App.jsx": "v2",
      "src/New.jsx": "new",
      "src/api/extra.js": "mine",
    });
    expect(readFileSync(join(dir, ".kliezer/project.json"), "utf8")).toContain(V2);
  });

  it("C48-F7-CL-1: a push after a pull keeps the attachments and the package layer on the server", async () => {
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff]);
    const s = state({ "a.txt": "v1", "attachments/1-1-logo.png": PNG, ".packages/package-lock.json": "V1" }, ["attachments/1-1-logo.png"]);
    api = await startProject(s, {
      // As the builder's push: `attachments/` always from the head, `.packages/` only when the push holds none.
      push: ({ seen }) => {
        const sent = new Map([...readTarGz(seen.body)].map(([p, f]) => [p, f.data]));
        const top = (p: string) => p.split("/")[0]!;
        const layer = [...sent.keys()].some((p) => top(p) === ".packages");
        const kept = [...s.files].filter(([p]) => top(p) === "attachments" || (top(p) === ".packages" && !layer));
        s.files = new Map([...[...sent].filter(([p]) => top(p) !== "attachments"), ...kept]);
        return { status: 202, json: { operation: "op_1" } };
      },
      getPush: () => done(),
    });
    // What an older kli left in the folder, and the agent has added a package since.
    put({ ".packages/package-lock.json": "V1" });
    s.files.set(".packages/package-lock.json", Buffer.from("V2"));
    writeProjectFile(dir, { project_id: "p_1", base_version: V1, host: api.host });
    await pull(["p_1", "app"], testContext(tmp, api.host).ctx);
    writeFileSync(join(dir, "a.txt"), "v2");
    await push(["app"], testContext(tmp, api.host).ctx);
    expect(Object.fromEntries([...s.files].map(([p, d]) => [p, d.toString("latin1")]))).toEqual({
      "a.txt": "v2",
      "attachments/1-1-logo.png": PNG.toString("latin1"),
      ".packages/package-lock.json": "V2",
    });
  });

  describe("C48-F7-CL-g1: a push names the files it left out that are not as kli pulled them", () => {
    const pinned = JSON.parse(readFileSync(new URL("../contracts/template-owned.json", import.meta.url), "utf8")) as { files: string[] };
    const NOTICE = "src/components/AiNotice.jsx";
    const LINK = "src/components/PrivacyLink.jsx";
    const template = Object.fromEntries(pinned.files.map((p) => [p, "template"]));

    /** The project with `files` and every template-owned file, pulled; a push keeps those from the head, as the platform does. */
    async function pulled(files: Record<string, string>) {
      const s = state({ ...template, ...files });
      api = await startProject(s, { push: () => ({ status: 202, json: { operation: "op_1" } }), getPush: () => done() });
      await pull(["p_1", "app"], testContext(tmp, api.host).ctx);
      return s;
    }
    async function pushed(): Promise<string> {
      const t = testContext(tmp, api!.host);
      await push(["app"], t.ctx);
      return t.out.join("");
    }
    /** The lines under the push's "Left out" line, null when it printed none. */
    const leftOut = (out: string) => /^Left out (\d+) files .*\n((?: {2}.*\n)+)/m.exec(out)?.[2]!.trimEnd().split("\n").map((l) => l.slice(2)) ?? null;

    it("the CLI's list is the pinned copy of the builder's", () => {
      expect(pinned.files).toHaveLength(9);
      expect(TEMPLATE_OWNED).toEqual(pinned.files);
    });

    it("every template-owned file: an edit is not sent, the push names it, and the next pull stops and names it", async () => {
      const s = await pulled({ "a.txt": "a" });
      put(Object.fromEntries(pinned.files.map((p) => [p, "mine"])));
      const out = await pushed();
      expect([...sent(pushes()[0]!).keys()]).toEqual(["a.txt"]);
      expect(leftOut(out)).toEqual([...pinned.files].sort());
      s.version = "3".repeat(40);
      const refused = await pull(["p_1", "app"], testContext(tmp, api!.host).ctx).catch((err: Error) => err.message);
      for (const path of pinned.files) expect(refused).toContain(`  ${path}\n`);
      expect(readFileSync(join(dir, LINK), "utf8")).toBe("mine");
    });

    it("names only the edited ones, and says nothing when there is none", async () => {
      await pulled({ "a.txt": "a" });
      put({ "node_modules/x.js": "x", ".env": "SECRET=1" });
      expect(leftOut(await pushed())).toBeNull();
      put({ [LINK]: "mine" });
      expect(leftOut(await pushed())).toEqual([LINK]);
    });

    it("names an edited file that push never sends or .gitignore names, when kli pulled or pushed it", async () => {
      await pulled({ "a.txt": "a", ".env.example": "KEY=", "data/x.csv": "1", "data/y.csv": "1" });
      put({ "mine.log": "1" });
      await pushed();
      put({ ".gitignore": "data/\n*.log\n", ".env.example": "KEY=\nMORE=", "data/x.csv": "2", "mine.log": "2", "other.log": "never pushed" });
      expect(leftOut(await pushed())).toEqual([".env.example", "data/x.csv", "mine.log"]);
    });

    it("names a template-owned file kli has no record of: the person's own, or an older kli's pull", async () => {
      await startPush();
      put({ "a.txt": "a", [NOTICE]: "mine", "Scripts/Routes.js": "in another case" });
      expect(leftOut(await pushed())).toEqual(["Scripts/Routes.js", NOTICE]);
    });

    it("names an edited one in a folder that .gitignore names (Codex P2)", async () => {
      await pulled({ "a.txt": "a" });
      put({ ".gitignore": "src/components/\n", [LINK]: "mine" });
      expect(leftOut(await pushed())).toEqual([LINK]);
    });

    it("names one in such a folder also when kli has no record of it (Codex P2)", async () => {
      await startPush();
      put({ "a.txt": "a", ".gitignore": "src/components/\n", [LINK]: "mine", "src/components/Own.jsx": "never pushed" });
      expect(leftOut(await pushed())).toEqual([LINK]);
    });

    // An older kli sent it before the builder's list had it: the platform kept its own copy, so those bytes are only here.
    it("names one that is recorded as pushed, and the next pull stops for it (risk review P3)", async () => {
      const s = await pulled({ "a.txt": "a" });
      const file = join(dir, ".kliezer/files.json");
      const record = JSON.parse(readFileSync(file, "utf8")) as { pulled: Record<string, string[]>; pushed: Record<string, string[]> };
      delete record.pulled[LINK];
      record.pushed[LINK] = [sha256(Buffer.from("mine"))];
      put({ [LINK]: "mine", ".kliezer/files.json": JSON.stringify(record) });
      expect(leftOut(await pushed())).toEqual([LINK]);
      s.version = "3".repeat(40);
      await expect(pull(["p_1", "app"], testContext(tmp, api!.host).ctx)).rejects.toThrow(`  ${LINK}\n`);
      expect(readFileSync(join(dir, LINK), "utf8")).toBe("mine");
    });

    it("a file larger than any a pull writes is changed without being read (Codex P2)", async () => {
      await startPush();
      put({ "a.txt": "a", ".gitignore": "data/\n", "data/big.csv": "" });
      truncateSync(join(dir, "data/big.csv"), ZIP_ENTRY_MAX + 1);
      // Its own hash as the record: only a push that does not read it can call it changed.
      const sha = sha256(Buffer.alloc(ZIP_ENTRY_MAX + 1));
      put({ ".kliezer/files.json": JSON.stringify({ project_id: "p_1", host: api!.host, pulled: { "data/big.csv": [sha] }, pushed: {} }) });
      expect(leftOut(await pushed())).toEqual(["data/big.csv"]);
    });

    it("names a link or a folder in such a file's place, and not a deleted file or one that became a folder that is sent", async () => {
      await pulled({ "a.txt": "a", b: "b" });
      for (const path of [NOTICE, LINK, "scripts/routes.js", "b"]) unlinkSync(join(dir, path));
      symlinkSync("../../a.txt", join(dir, NOTICE));
      put({ [`${LINK}/x.js`]: "x", "b/c.txt": "c" });
      expect(leftOut(await pushed())).toEqual([NOTICE, LINK]);
      expect([...sent(pushes()[0]!).keys()]).toEqual(["a.txt", "b/c.txt"]);
    });

    it("names them before the push is sent, so a refused push says it too", async () => {
      await startPush({ polls: [failed({ code: "checks_failed", message: "The push failed its checks", checks: [{ name: "build", ok: false, output: "no such prop" }] })] });
      put({ "a.txt": "a", [LINK]: "mine" });
      const t = testContext(tmp, api!.host);
      await expect(push(["app"], t.ctx)).rejects.toThrow("no such prop");
      expect(leftOut(t.out.join(""))).toEqual([LINK]);
    });
  });

  it.runIf(process.platform !== "win32")("carry-in (avi-devx P3 on cli#4): a pulled 100755 file is pushed 0755 again", async () => {
    let body: Buffer | undefined;
    api = await startProject(state({ "run.sh": "#!/bin/sh\n", "a.txt": "a" }, [], ["run.sh"]), {
      push: ({ seen }) => ((body = seen.body), { status: 202, json: { operation: "op_1" } }),
      getPush: () => done(),
    });
    await pull(["p_1", "app"], testContext(tmp, api.host).ctx);
    await push(["app"], testContext(tmp, api.host).ctx);
    const tar = readTarGz(body!);
    expect(tar.get("run.sh")!.mode).toBe(0o755);
    expect(tar.get("a.txt")!.mode).toBe(0o644);
  });
});
