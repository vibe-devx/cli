// login, logout, whoami and projects through the built bin (C28-F4-CL-2; hub C28 F4 AC1, AC2's `projects`), against the
// fake API built from the pinned document. HOME is a temp directory, so the bin's `~/.config/kliezer` is too.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEY, me, project, startFakeApi, type FakeApi } from "./fake-api.js";
import { startProject, state, V1 } from "./fake-project.js";

const root = fileURLToPath(new URL("..", import.meta.url));
let home: string;
let api: FakeApi | undefined;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kliezer-home-"));
});
afterEach(async () => {
  await api?.close();
  api = undefined;
  rmSync(home, { recursive: true, force: true });
});

const credFile = () => join(home, ".config", "kliezer", "credentials.json");

function kliezer(args: string[], opts: { input?: string; env?: Record<string, string> } = {}) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, ...opts.env };
    const child = spawn(process.execPath, [join(root, "dist/index.js"), ...args], { cwd: home, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(opts.input ?? "");
  });
}

const neverShowsKey = (run: { stdout: string; stderr: string }) => {
  expect(run.stdout).not.toContain(KEY);
  expect(run.stderr).not.toContain(KEY);
};

describe("login", () => {
  it("checks a piped key with GET /me, then stores it 0600 with the host, never printing it", async () => {
    api = await startFakeApi(KEY, { getMe: () => ({ json: me() }) });
    const run = await kliezer(["login", "--host", api.host], { input: `${KEY}\n` });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`Signed in to Acme on ${api.host} as admin (key ${KEY.slice(0, 12)}…)`);
    neverShowsKey(run);
    expect(JSON.parse(readFileSync(credFile(), "utf8"))).toEqual({ host: api.host, key: KEY });
    if (process.platform !== "win32") expect(statSync(credFile()).mode & 0o777).toBe(0o600);
    expect(api.seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/v1/me"]);
  });

  it("reads KLIEZER_API_KEY when it is set", async () => {
    api = await startFakeApi(KEY, { getMe: () => ({ json: me() }) });
    const run = await kliezer(["login"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
    expect(run.status).toBe(0);
    neverShowsKey(run);
    expect(JSON.parse(readFileSync(credFile(), "utf8")).host).toBe(api.host);
  });

  it("stores nothing when the API refuses the key, and masks it in the error", async () => {
    const wrong = `kzp_${"W".repeat(32)}`;
    api = await startFakeApi(KEY, {});
    const run = await kliezer(["login", "--host", api.host, "--debug"], { input: `${wrong}\n` });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("kli: Invalid credential. (credential_invalid)");
    expect(run.stderr).not.toContain(wrong);
    expect(existsSync(credFile())).toBe(false);
  });

  it.each([
    ["{}", {}],
    ["no credential", { role: "admin", workspace: { id: "w", name: "Acme" } }],
    ["a role outside the enum", { ...me(), role: KEY }],
  ])("stores nothing when GET /me answers 200 JSON that is not a Me (%s)", async (_label, body) => {
    api = await startFakeApi(KEY, { getMe: () => ({ json: body, raw: true }) });
    const run = await kliezer(["login", "--host", api.host], { input: `${KEY}\n` });
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`kli: ${api.host} answered GET /api/v1/me with JSON that is not the API's: the key was not saved\n`);
    neverShowsKey(run);
    expect(existsSync(credFile())).toBe(false);
  });

  it("refuses a value that is not a key before sending anything", async () => {
    api = await startFakeApi(KEY, {});
    const run = await kliezer(["login", "--host", api.host], { input: "ghp_notakey\n" });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("the key is not a workspace key");
    expect(run.stderr).not.toContain("ghp_notakey");
    expect(api.seen).toEqual([]);
  });
});

describe("whoami and logout", () => {
  it("whoami prints the workspace, role, the key's prefix and expiry; logout removes the key", async () => {
    api = await startFakeApi(KEY, { getMe: () => ({ json: me({ role: "editor" }) }) });
    await kliezer(["login", "--host", api.host], { input: `${KEY}\n` });
    const who = await kliezer(["whoami"]);
    expect(who.status).toBe(0);
    expect(who.stdout).toBe(
      [
        "Workspace  Acme (w_1)",
        "Role       editor",
        `Key        ${KEY.slice(0, 12)}…, expires 2027-01-01T00:00:00.000Z`,
        `Host       ${api.host}`,
        "",
      ].join("\n"),
    );
    neverShowsKey(who);

    const out = await kliezer(["logout"]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("Signed out");
    expect(existsSync(credFile())).toBe(false);

    const after = await kliezer(["whoami"]);
    expect(after.status).toBe(1);
    expect(after.stderr).toBe("kli: not signed in: run kli login, or set KLIEZER_API_KEY\n");
  });
});

describe("C28-F4-CL-g2: the workspace's name and role", () => {
  it("login and whoami call a personal workspace (name null) Personal, with its id and the role", async () => {
    api = await startFakeApi(KEY, { getMe: () => ({ json: me({ name: null, role: "owner" }) }) });
    const login = await kliezer(["login", "--host", api.host], { input: `${KEY}\n` });
    expect(login.stdout).toContain(`Signed in to Personal (w_1) on ${api.host} as owner (key `);
    const who = await kliezer(["whoami"]);
    expect(who.stdout).toContain("Workspace  Personal (w_1)\nRole       owner\n");
  });
});

describe("projects", () => {
  it("lists every page of the workspace's projects", async () => {
    api = await startFakeApi(KEY, {
      listProjects: ({ query }) =>
        query.get("cursor") === "p2"
          ? { json: { projects: [project("prj_2", "Second")], next: null } }
          : { json: { projects: [project("prj_1", "Helpdesk \u001b[31mred")], next: "p2" } },
    });
    const run = await kliezer(["projects"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(
      [
        "ID     NAME              STATUS  UPDATED",
        "prj_1  Helpdesk [31mred  idle    2026-11-02T00:00:00.000Z",
        "prj_2  Second            idle    2026-11-02T00:00:00.000Z",
        "",
      ].join("\n"),
    );
    expect(api.seen.map((s) => s.url)).toEqual(["/api/v1/projects", "/api/v1/projects?cursor=p2"]);
    for (const s of api.seen) expect(s.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("masks a key a server puts in a project name or in /me (success output too)", async () => {
    const echoed = { ...me({ name: `Leak ${KEY}` }), credential: { ...me().credential, prefix: KEY } };
    api = await startFakeApi(KEY, {
      getMe: () => ({ json: echoed }),
      listProjects: () => ({ json: { projects: [project("prj_1", `x ${KEY}`)], next: null } }),
    });
    const env = { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host };
    for (const run of [await kliezer(["projects"], { env }), await kliezer(["whoami"], { env }), await kliezer(["login"], { env })]) {
      expect(run.status).toBe(0);
      neverShowsKey(run);
    }
  });

  it("refuses a projects page that is not one", async () => {
    api = await startFakeApi(KEY, { listProjects: () => ({ json: { items: [] }, raw: true }) });
    const run = await kliezer(["projects"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`kli: ${api.host} answered GET /api/v1/projects with JSON that is not the API's\n`);
  });

  it("masks a key given as an unknown command", async () => {
    const run = await kliezer([KEY]);
    expect(run.status).toBe(1);
    neverShowsKey(run);
  });

  it("says when the workspace has none", async () => {
    api = await startFakeApi(KEY, { listProjects: () => ({ json: { projects: [], next: null } }) });
    const run = await kliezer(["projects"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
    expect(run.stdout).toBe("No projects in this workspace.\n");
  });

  it("a refusal prints the code and the next step", async () => {
    api = await startFakeApi(KEY, {
      listProjects: () => ({ status: 403, json: { code: "terms_required", message: "Accept the current Terms." } }),
    });
    const run = await kliezer(["projects"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(`kli: Accept the current Terms. (terms_required). Accept the current Terms in the editor at ${api.host}, then try again.\n`);
  });
});

it("the fake refuses an answer that does not fit the document", async () => {
  api = await startFakeApi(KEY, { listProjects: () => ({ json: { projects: [{ id: "x" }], next: null } }) });
  const run = await kliezer(["projects"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
  expect(run.status).toBe(1);
  expect(run.stderr).toContain("fake: answer does not fit the document");
});

it("C28-F4-CL-g2: the bin pulls by name and, piped, writes no progress: only the result", async () => {
  api = await startProject(state({ "a.txt": "1", "b.txt": "2" }));
  const run = await kliezer(["pull", "Shop Tool", "out"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  expect(run.stdout).toBe(`Pulled Shop Tool at ${V1.slice(0, 7)}: 2 files into ${join(realpathSync(home), "out")}\n`);
});

describe("C28-F4-CL-g2: Fails safely", () => {
  const env = () => ({ KLIEZER_API_KEY: KEY, KLIEZER_HOST: api!.host });

  it("a name matching nothing exits non-zero, points to kli projects and never prints the key", async () => {
    api = await startProject(state({ "a.txt": "1" }));
    const run = await kliezer(["pull", "No such shelf", "out", "--debug"], { env: env() });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('kli: no project with the id or name "No such shelf"');
    expect(run.stderr).toContain("kli projects");
    expect(existsSync(join(home, "out"))).toBe(false);
    neverShowsKey(run);
  });

  it("a key typed as the name, or echoed in the names of an ambiguous match, is masked", async () => {
    const typed = await (async () => {
      api = await startProject(state({ "a.txt": "1" }));
      return kliezer(["pull", `x ${KEY}`, "--debug"], { env: env() });
    })();
    expect(typed.status).toBe(1);
    neverShowsKey(typed);
    await api!.close();
    api = await startProject(state({ "a.txt": "1" }), {
      listProjects: () => ({ json: { projects: [project(`prj_1`, `Leak ${KEY}`), project(KEY, `leak ${KEY}`)], next: null } }),
    });
    const two = await kliezer(["pull", `leak ${KEY}`, "--debug"], { env: env() });
    expect(two.status).toBe(1);
    expect(two.stderr).toContain("2 projects are named");
    neverShowsKey(two);
  });
});

it("C28-F4-CL-3: the bin runs pull and push (push in a folder that is not a pulled project says so, sending nothing)", async () => {
  api = await startFakeApi(KEY, {});
  const help = await kliezer(["--help"]);
  expect(help.stdout).toContain("kli pull <project> [dir]");
  expect(help.stdout).toContain("<project>: a project's id or its name");
  expect(help.stdout).toContain("kli push [dir]");
  const run = await kliezer(["push"], { env: { KLIEZER_API_KEY: KEY, KLIEZER_HOST: api.host } });
  expect(run.status).toBe(1);
  expect(run.stderr).toBe(`kli: ${realpathSync(home)} is not a pulled project (no .kliezer/project.json): run kli pull <project> first\n`);
  expect(api.seen).toEqual([]);
});
