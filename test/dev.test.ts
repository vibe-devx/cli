// `kliezer dev` (C28-F4-CL-4; hub C28 F4 AC4, D8) against the fake API with the programs faked: the Admin path (asked,
// then local dev on), the Editor message, the environment npm and Vite get (VITE_API_URL from the code zip's .env, no
// key), the pull when the folder is not the project's yet, and Ctrl-C stopping Vite.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dev, runtimeUrl } from "../src/commands/dev.js";
import type { Child, Context, Exit } from "../src/context.js";
import { readProjectFile, writeProjectFile } from "../src/project-file.js";
import { sha256 } from "../src/pull-record.js";
import { KEY, me, testContext, type FakeApi, type Handler } from "./fake-api.js";
import { startProject, state, V1, type ProjectState } from "./fake-project.js";

let tmp: string;
let api: FakeApi | undefined;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kliezer-dev-"));
});
afterEach(async () => {
  await api?.close();
  api = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

interface Spawned {
  command: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  killed: NodeJS.Signals[];
  exit: (e: Exit) => void;
}

const code = (n: number): Exit => ({ code: n, signal: null });
const signal = (s: NodeJS.Signals): Exit => ({ code: null, signal: s });

/** A context whose programs are faked: npm install ends `install` (exit 0), Vite runs until killed (or ends `vite`). */
function devContext(opts: { answer?: string; install?: Exit; vite?: Exit } = {}) {
  const t = testContext(tmp, api!.host);
  const spawned: Spawned[] = [];
  const asked: string[] = [];
  let interrupt: (() => void) | undefined;
  t.ctx.env = { ...t.ctx.env, PATH: "/usr/bin", HOME: "/home/maker" };
  t.ctx.ask = async (q) => (asked.push(q), opts.answer ?? "");
  t.ctx.onInterrupt = (h) => ((interrupt = h), () => (interrupt = undefined));
  t.ctx.spawn = (command, args, o): Child => {
    let exit!: (e: Exit) => void;
    const exited = new Promise<Exit>((r) => (exit = r));
    const s: Spawned = { command, args, cwd: o.cwd, env: o.env, killed: [], exit };
    spawned.push(s);
    const isVite = args.includes("vite");
    if (!isVite) setImmediate(() => exit(opts.install ?? code(0)));
    else if (opts.vite !== undefined) setImmediate(() => exit(opts.vite!));
    else setImmediate(() => interrupt?.()); // the builder presses Ctrl-C once Vite runs
    return { exited, kill: (sig) => (s.killed.push(sig), exit(signal(sig))) };
  };
  return { ...t, spawned, asked, ctx: t.ctx as Context };
}

async function startDev(role: string, s: ProjectState = state({ "package.json": "{}", "src/App.jsx": "x" })) {
  const setLocal: unknown[] = [];
  const handlers: Record<string, Handler> = {
    getMe: () => ({ json: me({ role }) }),
    setLocalDev: ({ seen }) => (setLocal.push(JSON.parse(seen.body.toString())), { json: { on: true } }),
  };
  api = await startProject(s, handlers);
  return setLocal;
}

function pulled(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
  writeProjectFile(dir, { project_id: "p_1", base_version: V1, host: api!.host });
}

describe("dev", () => {
  it("AC4 Admin: asks, turns local dev on after a yes, then npm install and Vite on 5173 with VITE_API_URL and no key", async () => {
    const setLocal = await startDev("admin");
    const app = join(tmp, "app");
    pulled(app);
    const t = devContext({ answer: "y" });
    t.ctx.cwd = app;
    await dev([], t.ctx);

    expect(t.asked).toHaveLength(1);
    expect(t.asked[0]).toContain("Allow local development on Shop Tool?");
    expect(t.asked[0]).toContain("http://localhost:5173");
    expect(setLocal).toEqual([{ on: true }]);
    const out = t.out.join("");
    expect(out).toContain("Local development is on for Shop Tool");
    expect(out).toContain("Data: Shop Tool's own backend at https://p-1.kliezer.app");

    expect(t.spawned.map((s) => [s.command, ...s.args].join(" "))).toEqual(["npm install", "npm exec --no -- vite --port 5173 --strictPort"]);
    for (const s of t.spawned) {
      expect(s.cwd).toBe(app);
      expect(s.env.VITE_API_URL).toBe("https://p-1.kliezer.app");
      expect(s.env.npm_config_legacy_peer_deps).toBe("true");
      expect(s.env.PATH).toBe("/usr/bin");
      expect(s.env.HOME).toBe("/home/maker");
      expect(Object.keys(s.env).filter((k) => k.startsWith("KLIEZER_"))).toEqual([]);
      expect(JSON.stringify(s.env)).not.toContain(KEY);
    }
  });

  it("Admin who answers no (or stdin ends): local dev is not touched, Vite still runs", async () => {
    const setLocal = await startDev("owner");
    pulled(join(tmp, "app"));
    const t = devContext({ answer: "" });
    t.ctx.cwd = join(tmp, "app");
    await dev([], t.ctx);
    expect(setLocal).toEqual([]);
    expect(t.out.join("")).toContain("Local development left as it is");
    expect(t.spawned).toHaveLength(2);
  });

  it("AC4 Editor: not asked, local dev not touched, told what to ask an Admin; Vite still runs", async () => {
    const setLocal = await startDev("editor");
    pulled(join(tmp, "app"));
    const t = devContext();
    t.ctx.cwd = join(tmp, "app");
    await dev([], t.ctx);
    expect(t.asked).toEqual([]);
    expect(setLocal).toEqual([]);
    const out = t.out.join("");
    expect(out).toContain("Your key's role is editor: only an Admin can allow local development.");
    expect(out).toContain(`ask an Admin of Acme to turn on "Local development" in the project's settings (${api!.host}/projects/p_1)`);
    expect(t.spawned).toHaveLength(2);
  });

  it("Ctrl-C stops Vite (SIGINT) and dev returns", async () => {
    await startDev("editor");
    pulled(join(tmp, "app"));
    const t = devContext();
    t.ctx.cwd = join(tmp, "app");
    await dev([], t.ctx);
    expect(t.spawned[1]!.killed).toEqual(["SIGINT"]);
    expect(t.out.join("")).toMatch(/Stopped\.\n$/);
  });

  for (const [what, vite] of [["SIGINT", signal("SIGINT")], ["SIGTERM", signal("SIGTERM")], ["exit 130", code(130)]] as const) {
    it(`Grok P2: Vite ending on the terminal's Ctrl-C (${what}) before dev's handler runs is a stop, not an error`, async () => {
      await startDev("editor");
      pulled(join(tmp, "app"));
      const t = devContext({ vite });
      t.ctx.cwd = join(tmp, "app");
      await dev([], t.ctx);
      expect(t.out.join("")).toMatch(/Stopped\.\n$/);
    });
  }

  it("Vite failing with another exit code is an error", async () => {
    await startDev("editor");
    pulled(join(tmp, "app"));
    const t = devContext({ vite: code(1) });
    t.ctx.cwd = join(tmp, "app");
    await expect(dev([], t.ctx)).rejects.toThrow("Vite stopped with exit code 1");
  });

  it("pulls the project first when the folder is not its pull, then runs there", async () => {
    await startDev("editor");
    const t = devContext();
    await dev(["p_1"], t.ctx);
    const dir = join(tmp, "shop-tool");
    expect(readProjectFile(dir)?.project_id).toBe("p_1");
    expect(existsSync(join(dir, "src/App.jsx"))).toBe(true);
    expect(t.spawned[0]!.cwd).toBe(dir);
  });

  it("C28-F4-CL-g2: dev takes the project's name, as pull does", async () => {
    await startDev("editor");
    const t = devContext();
    await dev(["shop tool"], t.ctx);
    const dir = join(tmp, "shop-tool");
    expect(readProjectFile(dir)?.project_id).toBe("p_1");
    expect(t.spawned[0]!.cwd).toBe(dir);
  });

  it("C28-F4-CL-g2: a personal workspace (no name) reads as Personal with its id in the Editor message", async () => {
    api = await startProject(state({ "package.json": "{}" }), { getMe: () => ({ json: me({ role: "editor", name: null }) }) });
    pulled(join(tmp, "app"));
    const t = devContext();
    t.ctx.cwd = join(tmp, "app");
    await dev([], t.ctx);
    expect(t.out.join("")).toContain('ask an Admin of Personal (w_1) to turn on "Local development"');
  });

  it("Grok P3 on cli#5: the first dev <project> downloads the code zip once (the pull's zip gives the .env)", async () => {
    await startDev("editor");
    const t = devContext();
    await dev(["p_1"], t.ctx);
    expect(api!.seen.filter((s) => s.url.includes("/code.zip")).length).toBe(1);
    expect(t.spawned[0]!.env.VITE_API_URL).toBeDefined();
  });

  it("over its own folder dev downloads the code zip once, for the .env", async () => {
    await startDev("editor");
    pulled(join(tmp, "app"));
    const t = devContext();
    await dev(["p_1", "app"], t.ctx);
    expect(api!.seen.filter((s) => s.url.includes("/code.zip")).length).toBe(1);
  });

  it("does not pull again over this project's own folder (local edits stay)", async () => {
    await startDev("editor");
    const dir = join(tmp, "mine");
    pulled(dir);
    writeFileSync(join(dir, "src.jsx"), "edited");
    const t = devContext();
    await dev(["p_1", "mine"], t.ctx);
    expect(api!.seen.some((s) => s.url.includes("/files"))).toBe(false);
    expect(t.spawned[0]!.cwd).toBe(dir);
  });

  it("Codex P2: npm install killed by another signal (SIGKILL) is an error, not a stop", async () => {
    await startDev("editor");
    pulled(join(tmp, "app"));
    const t = devContext({ install: signal("SIGKILL") });
    t.ctx.cwd = join(tmp, "app");
    await expect(dev([], t.ctx)).rejects.toThrow("npm install stopped with the signal SIGKILL");
    expect(t.spawned).toHaveLength(1);
  });

  it("records the lock file npm install rewrote (C39-F8-CL-g227)", async () => {
    await startDev("editor", state({ "package.json": "{}", "package-lock.json": "lock" }));
    const t = devContext();
    const spawn = t.ctx.spawn;
    t.ctx.spawn = (command, args, o) => {
      if (args[0] === "install") writeFileSync(join(o.cwd, "package-lock.json"), "npm's");
      return spawn(command, args, o);
    };
    await dev(["p_1", "app"], t.ctx);
    const record = JSON.parse(readFileSync(join(tmp, "app/.kliezer/files.json"), "utf8")) as { pulled: Record<string, string[]> };
    expect(record.pulled["package-lock.json"]).toEqual([sha256(Buffer.from("lock")), sha256(Buffer.from("npm's"))]);
  });

  it("a failed npm install stops before Vite", async () => {
    await startDev("editor");
    pulled(join(tmp, "app"));
    const t = devContext({ install: code(1) });
    t.ctx.cwd = join(tmp, "app");
    await expect(dev([], t.ctx)).rejects.toThrow("npm install stopped with exit code 1");
    expect(t.spawned).toHaveLength(1);
  });

  it("a folder that is not a pulled project is refused before anything runs", async () => {
    await startDev("admin");
    const t = devContext();
    await expect(dev([], t.ctx)).rejects.toThrow("is not a pulled project");
    expect(t.spawned).toEqual([]);
  });

  it("a project file naming another API host: the key is not sent there", async () => {
    await startDev("admin");
    const app = join(tmp, "app");
    mkdirSync(app);
    writeProjectFile(app, { project_id: "p_1", base_version: V1, host: "https://evil.example" });
    const t = devContext();
    t.ctx.cwd = app;
    await expect(dev([], t.ctx)).rejects.toThrow("the key is not sent there");
    expect(api!.seen).toEqual([]);
  });

  it("a zip whose .env names no usable runtime URL is refused before anything runs", async () => {
    const s = state({ "package.json": "{}" });
    s.zip = [{ path: "p_1-1111111/.env", data: "VITE_API_URL=javascript:alert(1)\n" }];
    await startDev("editor", s);
    pulled(join(tmp, "app"));
    const t = devContext();
    t.ctx.cwd = join(tmp, "app");
    await expect(dev([], t.ctx)).rejects.toThrow("names no runtime URL");
    expect(t.spawned).toEqual([]);
  });

  it("refuses a usage it does not know", async () => {
    await expect(dev(["--fast"], testContext(tmp, "http://127.0.0.1:1").ctx)).rejects.toThrow("usage: kli dev");
    await expect(dev(["a", "b", "c"], testContext(tmp, "http://127.0.0.1:1").ctx)).rejects.toThrow("usage: kli dev");
  });
});

describe("runtimeUrl", () => {
  it("takes https, or http on loopback; refuses other schemes, other http hosts and credentials", () => {
    expect(runtimeUrl("VITE_API_URL=https://a-1.kliezer.app\n")).toBe("https://a-1.kliezer.app");
    expect(runtimeUrl("X=1\nVITE_API_URL=http://localhost:8787/\n")).toBe("http://localhost:8787");
    expect(runtimeUrl("VITE_API_URL=http://a-1.kliezer.app\n")).toBeNull();
    expect(runtimeUrl("VITE_API_URL=https://u:p@a-1.kliezer.app\n")).toBeNull();
    expect(runtimeUrl("VITE_API_URL=file:///etc/passwd\n")).toBeNull();
    expect(runtimeUrl("NOTHING=1\n")).toBeNull();
  });
});
