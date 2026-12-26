// `kliezer pull` (C28-F4-CL-3; hub C28 F4 AC2 and the pulled-path abuse cases) against the fake API: the files from the
// code zip (the export's own and rewritten ones from the file route), all at the listing's version; a hostile path, a
// link in the destination or in the zip, and a folder that is another project's are refused with nothing written.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pull } from "../src/commands/pull.js";
import { statusLine } from "../src/context.js";
import { readProjectFile, writeProjectFile } from "../src/project-file.js";
import { project, testContext, type FakeApi } from "./fake-api.js";
import { startProject, state, V1 } from "./fake-project.js";

let tmp: string;
let api: FakeApi | undefined;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "kliezer-pull-"));
});
afterEach(async () => {
  await api?.close();
  api = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

const routes = () => api!.seen.map((s) => `${s.method} ${decodeURIComponent(s.url)}`);

describe("pull", () => {
  it("AC2: writes the version's text and binary files and .kliezer/project.json, all at the listing's version, from the code zip", async () => {
    api = await startProject(state({ "index.html": "<html>é</html>\n", "src/App.jsx": "export default 1;\n", "public/logo.png": PNG }, ["public/logo.png"]));
    const t = testContext(tmp, api.host);
    await pull(["p_1"], t.ctx);
    const dir = join(tmp, "shop-tool");
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe("<html>é</html>\n");
    expect(readFileSync(join(dir, "src/App.jsx"), "utf8")).toBe("export default 1;\n");
    expect(readFileSync(join(dir, "public/logo.png"))).toEqual(PNG);
    expect(existsSync(join(dir, ".env"))).toBe(false); // the export's own files are not the version's
    expect(existsSync(join(dir, "EXPORT.md"))).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, ".kliezer/project.json"), "utf8"))).toEqual({ project_id: "p_1", base_version: V1, host: api.host });
    expect(t.out.join("")).toContain(`Pulled Shop Tool at ${V1.slice(0, 7)}: 3 files into ${dir}`);
    expect(routes()).toEqual([
      "GET /api/v1/projects/p_1",
      "GET /api/v1/projects/p_1/files",
      `GET /api/v1/projects/p_1/code.zip?version=${V1}`,
    ]);
  });

  describe("C28-F4-CL-g2: one request for the files, not one a file (the API takes 120 a minute)", () => {
    it("150 files take three requests", async () => {
      const files = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`src/f${i}.js`, `export default ${i};\n`]));
      api = await startProject(state(files));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/src/f149.js"), "utf8")).toBe("export default 149;\n");
      expect(routes()).toHaveLength(3);
    });

    it("the files the export writes or may rewrite are the version's, from the file route", async () => {
      const mine = { "package.json": '{"dependencies":{}}', ".npmrc": "save-exact=true\n", "EXPORT.md": "mine\n", ".env.example": "A=\n", "src/a.js": "a" };
      const s = state(mine);
      const root = "p_1-1111111";
      // The export adds a font dependency to package.json and writes its own .npmrc, EXPORT.md and .env.
      s.zip = [
        { path: `${root}/package.json`, data: '{"dependencies":{"@fontsource/inter":"5"}}' },
        { path: `${root}/.npmrc`, data: "legacy-peer-deps=true\n" },
        { path: `${root}/EXPORT.md`, data: "theirs\n" },
        { path: `${root}/src/a.js`, data: "a" },
      ];
      api = await startProject(s);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      for (const [path, text] of Object.entries(mine)) expect(readFileSync(join(tmp, "out", path), "utf8")).toBe(text);
      expect(routes().filter((r) => r.includes("/file?")).map((r) => /path=([^&]+)/.exec(r)![1])).toEqual(["package.json", ".npmrc", "EXPORT.md", ".env.example"]);
    });

    it("a package.json the export rewrote to the same size is still the version's", async () => {
      const s = state({ "package.json": '{"a":1}' });
      s.zip = [{ path: "p_1-1111111/package.json", data: '{"b":2}' }];
      api = await startProject(s);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/package.json"), "utf8")).toBe('{"a":1}');
    });

    it("Codex P3: a package.json over the file route's 1 MB comes from the zip at its listed size", async () => {
      const big = `{"description":"${"x".repeat(1024 * 1024)}"}`;
      api = await startProject(state({ "package.json": big }));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/package.json"), "utf8")).toBe(big);
    });

    it("a text file the zip holds at another size is read from the file route; a binary one is refused", async () => {
      const s = state({ "a.txt": "right" });
      s.zip = [{ path: "p_1-1111111/a.txt", data: "not right" }];
      api = await startProject(s);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/a.txt"), "utf8")).toBe("right");
      await api.close();
      const b = state({ "logo.png": PNG }, ["logo.png"]);
      b.zip = [{ path: "p_1-1111111/logo.png", data: "short" }];
      api = await startProject(b);
      await expect(pull(["p_1", "out2"], testContext(tmp, api.host).ctx)).rejects.toThrow(/lacks logo.png.*nothing was written/);
      expect(existsSync(join(tmp, "out2"))).toBe(false);
    });
  });

  describe("C48-F7-CL-1: attachments/ and .packages/, which the code zip leaves out", () => {
    it("AC6: a project with a binary attachment is pulled; its attachments stay online, said in one line", async () => {
      const layer = "x".repeat(1024 * 1024 + 1); // over the file route's limit, so no route gives it
      const files = { "index.html": "<html/>", "attachments/1-1-sketch.png": PNG, "attachments/2-1-notes.txt": "text", ".packages/package-lock.json": layer };
      api = await startProject(state(files, ["attachments/1-1-sketch.png"]));
      const t = testContext(tmp, api.host);
      await pull(["p_1", "out"], t.ctx);
      expect(readdirSync(join(tmp, "out")).sort()).toEqual([".kliezer", "index.html"]);
      expect(t.out.join("")).toBe(
        `Pulled Shop Tool at ${V1.slice(0, 7)}: 1 files into ${join(tmp, "out")}\nNot pulled: 2 files in attachments/. They stay online, and a push keeps them.\n`,
      );
      expect(routes().filter((r) => r.includes("/file?"))).toEqual([]);
    });

    it("a project without attachments says nothing of them", async () => {
      api = await startProject(state({ "a.txt": "1", ".packages/package.json": "{}" }));
      const t = testContext(tmp, api.host);
      await pull(["p_1", "out"], t.ctx);
      expect(t.out.join("")).toBe(`Pulled Shop Tool at ${V1.slice(0, 7)}: 1 files into ${join(tmp, "out")}\n`);
    });

    it("two attachments whose names differ in case only do not stop the pull", async () => {
      api = await startProject(state({ "a.txt": "1", "attachments/A.png": PNG, "attachments/a.png": PNG }));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/a.txt"), "utf8")).toBe("1");
    });

    it("Fails safely: a local attachments/ is not touched, also with --force", async () => {
      mkdirSync(join(tmp, "out/attachments"), { recursive: true });
      writeFileSync(join(tmp, "out/attachments/a.png"), "mine");
      api = await startProject(state({ "a.txt": "1", "attachments/a.png": PNG }, ["attachments/a.png"]));
      await pull(["p_1", "out", "--force"], testContext(tmp, api.host).ctx);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/attachments/a.png"), "utf8")).toBe("mine");
    });

    it("Fails safely: a folder of that name lower down is the app's own, so one the zip lacks is refused", async () => {
      const s = state({ "src/attachments/logo.png": PNG }, ["src/attachments/logo.png"]);
      s.zip = [];
      api = await startProject(s);
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/lacks src\/attachments\/logo.png.*nothing was written/);
      expect(existsSync(join(tmp, "out"))).toBe(false);
    });
  });

  it("takes a file over the file route's 1 MB from the zip, never the cut text", async () => {
    const big = "x".repeat(1024 * 1024 + 10);
    api = await startProject(state({ "big.txt": big }));
    await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
    expect(readFileSync(join(tmp, "out/big.txt"), "utf8")).toBe(big);
    expect(routes()).toContain(`GET /api/v1/projects/p_1/code.zip?version=${V1}`);
  });

  it("a file that is not UTF-8 keeps its bytes", async () => {
    api = await startProject(state({ "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9]) }));
    await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
    expect(readFileSync(join(tmp, "out/latin1.txt"))).toEqual(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  });

  it("a project with no version yet says so and writes nothing", async () => {
    const s = state({});
    s.version = null;
    api = await startProject(s);
    await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow("has no version yet");
    expect(existsSync(join(tmp, "out"))).toBe(false);
  });

  describe("abuse: hostile paths from the server", () => {
    for (const path of ["../evil.js", "/etc/evil", "src/../../evil.js", "a\\..\\evil", ".kliezer/project.json", "src/.git/config", "C:/evil", "a//b", ".GIT/hooks/post-checkout", "src/.Git/config", ".KLIEZER/project.json"]) {
      it(`refuses ${JSON.stringify(path)} before writing anything`, async () => {
        const s = state({ "ok.txt": "fine" });
        s.listing = [{ path: "ok.txt", size: 4 }, { path, size: 4 }];
        api = await startProject(s);
        await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/nothing was written/);
        expect(readdirSync(tmp)).toEqual([]);
      });
    }

    it("refuses a path named twice (also in another case)", async () => {
      const s = state({ "a.txt": "1" });
      s.listing = [{ path: "a.txt", size: 1 }, { path: "A.txt", size: 1 }];
      api = await startProject(s);
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/twice/);
    });
  });

  describe("abuse: links", () => {
    it("a safe-looking path under a link in the destination (src -> outside) is refused and nothing is written through it", async () => {
      const outside = join(tmp, "outside");
      mkdirSync(outside);
      const dir = join(tmp, "out");
      mkdirSync(dir);
      symlinkSync(outside, join(dir, "src"));
      api = await startProject(state({ "src/page.jsx": "evil" }));
      writeProjectFile(dir, { project_id: "p_1", base_version: V1, host: api.host });
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/is a link; nothing is written through it/);
      expect(readdirSync(outside)).toEqual([]);
    });

    it("Grok P2: a destination folder that is itself a link is refused", async () => {
      const outside = join(tmp, "outside");
      mkdirSync(outside);
      symlinkSync(outside, join(tmp, "shop-tool"));
      api = await startProject(state({ "a.txt": "evil" }));
      await expect(pull(["p_1"], testContext(tmp, api.host).ctx)).rejects.toThrow(/is a link; nothing is written through it/);
      expect(readdirSync(outside)).toEqual([]);
    });

    it("a file that is a link in the destination is not written through", async () => {
      const target = join(tmp, "target.txt");
      writeFileSync(target, "keep");
      const dir = join(tmp, "out");
      mkdirSync(dir);
      symlinkSync(target, join(dir, "a.txt"));
      api = await startProject(state({ "a.txt": "evil" }));
      await expect(pull(["p_1", "out", "--force"], testContext(tmp, api.host).ctx)).rejects.toThrow(/is a link/);
      expect(readFileSync(target, "utf8")).toBe("keep");
      expect(lstatSync(join(dir, "a.txt")).isSymbolicLink()).toBe(true);
    });

    it("a zip entry that is a link is refused, nothing written", async () => {
      const s = state({ "logo.png": PNG }, ["logo.png"]);
      s.zip = [{ path: "p_1-1111111/logo.png", data: "/etc/passwd", link: true }];
      api = await startProject(s);
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/not a regular file \(a link\?\).*nothing was written/);
      expect(existsSync(join(tmp, "out"))).toBe(false);
    });

    it("a zip entry whose CRC does not match is refused", async () => {
      const s = state({ "logo.png": PNG }, ["logo.png"]);
      s.zip = [{ path: "p_1-1111111/logo.png", data: PNG, badCrc: true }];
      api = await startProject(s);
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/size or CRC/);
    });

    it("a zip that lacks a binary file is refused", async () => {
      const s = state({ "logo.png": PNG }, ["logo.png"]);
      s.zip = [{ path: "p_1-1111111/other.png", data: PNG }];
      api = await startProject(s);
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/lacks logo.png/);
    });
  });

  describe("the destination folder", () => {
    it("Fails safely: a non-empty folder that is not this project is refused unless --force", async () => {
      const dir = join(tmp, "out");
      mkdirSync(dir);
      writeFileSync(join(dir, "mine.txt"), "mine");
      api = await startProject(state({ "a.txt": "1" }));
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/not empty and is not a pull of this project.*--force/);
      expect(readdirSync(dir)).toEqual(["mine.txt"]);

      await pull(["p_1", "out", "--force"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("1");
      expect(readFileSync(join(dir, "mine.txt"), "utf8")).toBe("mine");
    });

    it("another project's folder is refused unless --force", async () => {
      const dir = join(tmp, "out");
      mkdirSync(dir);
      api = await startProject(state({ "a.txt": "1" }));
      writeProjectFile(dir, { project_id: "p_other", base_version: V1, host: api.host });
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/not a pull of this project/);
    });

    it("Codex P2: the same project id on another host is not this project: refused unless --force", async () => {
      const dir = join(tmp, "out");
      mkdirSync(dir);
      writeFileSync(join(dir, "mine.txt"), "mine");
      api = await startProject(state({ "mine.txt": "theirs" }));
      writeProjectFile(dir, { project_id: "p_1", base_version: V1, host: "https://staging.kliezer.com" });
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/not a pull of this project/);
      expect(readFileSync(join(dir, "mine.txt"), "utf8")).toBe("mine");
    });

    it("this project's own folder is pulled again without --force; an edited file only with it (C39-F8-CL-g227)", async () => {
      api = await startProject(state({ "a.txt": "1" }));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      writeFileSync(join(tmp, "out/a.txt"), "edited");
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(/nothing was changed:\n {2}a\.txt\n.*--force/);
      expect(readFileSync(join(tmp, "out/a.txt"), "utf8")).toBe("edited");
      await pull(["p_1", "out", "--force"], testContext(tmp, api.host).ctx);
      expect(readFileSync(join(tmp, "out/a.txt"), "utf8")).toBe("1");
    });
  });

  describe("carry-in (avi-devx P3 on cli#4): the executable bit comes from the zip's Unix modes", () => {
    const posix = process.platform !== "win32";
    const mode = (p: string) => statSync(p).mode & 0o777;

    it.runIf(posix)("a 100755 text file (from the route) and binary file (from the zip) are written 0755, the rest 0644", async () => {
      api = await startProject(state({ "scripts/run.sh": "#!/bin/sh\n", "bin/tool": PNG, "src/App.jsx": "x" }, ["bin/tool"], ["scripts/run.sh", "bin/tool"]));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(mode(join(tmp, "out/scripts/run.sh"))).toBe(0o755);
      expect(mode(join(tmp, "out/bin/tool"))).toBe(0o755);
      expect(mode(join(tmp, "out/src/App.jsx"))).toBe(0o644);
      expect(routes()).toContain(`GET /api/v1/projects/p_1/code.zip?version=${V1}`);
    });

    it.runIf(posix)("a pull over this project's folder sets the head's mode on files that exist (both ways)", async () => {
      api = await startProject(state({ "run.sh": "#!/bin/sh\n", "a.txt": "a" }, [], ["run.sh"]));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      chmodSync(join(tmp, "out/run.sh"), 0o644);
      chmodSync(join(tmp, "out/a.txt"), 0o755);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(mode(join(tmp, "out/run.sh"))).toBe(0o755);
      expect(mode(join(tmp, "out/a.txt"))).toBe(0o644);
    });

    it.runIf(posix)("a file the zip lacks (the export leaves some out) is written 0644 and the pull goes on", async () => {
      const s = state({ "a.txt": "a", "run.sh": "x" }, [], ["run.sh"]);
      s.zip = [{ path: "p_1-1111111/a.txt", data: "a" }];
      api = await startProject(s);
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(mode(join(tmp, "out/run.sh"))).toBe(0o644);
    });
  });

  describe("C28-F4-CL-g2: the project by its name", () => {
    const two = (a: [string, string], b: [string, string]) => ({
      listProjects: ({ query }: { query: URLSearchParams }) =>
        query.get("cursor") === "p2" ? { json: { projects: [project(...b)], next: null } } : { json: { projects: [project(...a)], next: "p2" } },
    });

    it("a name with a space, in any case, is found in the project list and never sent as an id", async () => {
      api = await startProject(state({ "a.txt": "1" }));
      const t = testContext(tmp, api.host);
      await pull(["sHOP tOOL", "out"], t.ctx);
      expect(readFileSync(join(tmp, "out/a.txt"), "utf8")).toBe("1");
      expect(readProjectFile(join(tmp, "out"))?.project_id).toBe("p_1");
      expect(routes().slice(0, 2)).toEqual(["GET /api/v1/projects", "GET /api/v1/projects/p_1/files"]);
    });

    it("a one-word name is tried as an id first, then looked up on every page", async () => {
      api = await startProject(state({ "a.txt": "1" }), two(["p_other", "Other"], ["p_1", "Shelf"]));
      await pull(["shelf"], testContext(tmp, api.host).ctx);
      expect(existsSync(join(tmp, "shelf/a.txt"))).toBe(true); // the folder is the project's name
      expect(routes().slice(0, 4)).toEqual([
        "GET /api/v1/projects/shelf",
        "GET /api/v1/projects",
        "GET /api/v1/projects?cursor=p2",
        "GET /api/v1/projects/p_1/files",
      ]);
    });

    it("an id wins over another project's name that equals it: no list is read", async () => {
      api = await startProject(state({ "a.txt": "1" }), { listProjects: () => ({ json: { projects: [project("p_2", "p_1")], next: null } }) });
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      expect(routes()).not.toContain("GET /api/v1/projects");
      expect(readProjectFile(join(tmp, "out"))?.project_id).toBe("p_1");
    });

    it("a name two projects have lists both with their ids and writes nothing, across pages", async () => {
      api = await startProject(state({ "a.txt": "1" }), two(["p_1", "Shelf one"], ["p_2", "shelf ONE"]));
      await expect(pull(["Shelf one", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(
        '2 projects are named "Shelf one": use the id of the one you mean\n  p_1  Shelf one\n  p_2  shelf ONE',
      );
      expect(readdirSync(tmp)).toEqual([]);
      expect(routes().some((r) => r.includes("/files"))).toBe(false);
    });

    it("part of a name is no match: the refusal says to quote it and where the list is", async () => {
      api = await startProject(state({ "a.txt": "1" }));
      await expect(pull(["Shop", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow(
        'no project with the id or name "Shop" in the workspace of this key (kli projects lists them; a name with spaces needs quotes)',
      );
      expect(readdirSync(tmp)).toEqual([]);
    });

    it('".." is a name only: it never reaches a URL path', async () => {
      api = await startProject(state({ "a.txt": "1" }));
      await expect(pull(["..", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow("no project with the id or name");
      expect(routes()).toEqual(["GET /api/v1/projects"]);
    });

    it("a 404 that is not the API's (a wrong host's page) is not turned into a name search", async () => {
      api = await startProject(state({ "a.txt": "1" }), { getProject: () => ({ status: 404, text: "<html>" }) });
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow("not the API's JSON");
      expect(routes()).toEqual(["GET /api/v1/projects/p_1"]);
    });

    it("another refusal passes through without a name search", async () => {
      api = await startProject(state({ "a.txt": "1" }), { getProject: () => ({ status: 403, json: { code: "forbidden_role", message: "No." } }) });
      await expect(pull(["p_1", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow("No.");
      expect(routes()).toEqual(["GET /api/v1/projects/p_1"]);
    });

    it("a list entry that is not a project is refused", async () => {
      api = await startProject(state({ "a.txt": "1" }), { listProjects: () => ({ json: { projects: [{ id: "p_1", name: 7 }], next: null }, raw: true }) });
      await expect(pull(["Shop Tool", "out"], testContext(tmp, api.host).ctx)).rejects.toThrow("GET /api/v1/projects with JSON that is not the API's");
    });
  });

  describe("C28-F4-CL-g2: progress", () => {
    /** The status line and the output in the order they were written. */
    const watched = () => {
      const t = testContext(tmp, api!.host);
      const events: string[] = [];
      t.ctx.status = (s) => events.push(`status:${s}`);
      t.ctx.out = (s) => events.push(`out:${s}`);
      return { t, events };
    };

    it("on a terminal counts the files, names the zip and the writing, and clears the line before the result", async () => {
      api = await startProject(state({ "a.txt": "1", "package.json": "{}", ".env.example": "A=\n", "logo.png": PNG }, ["logo.png"]));
      const { t, events } = watched();
      await pull(["p_1", "out"], t.ctx);
      expect(events.slice(0, 5)).toEqual([
        "status:Pulling: listing the files…",
        "status:Pulling 4 files: downloading the code zip…",
        "status:Pulling: file 3 of 4…",
        "status:Pulling: file 4 of 4…",
        "status:Pulling: writing 4 files…",
      ]);
      const result = events.findIndex((e) => e.startsWith("out:Pulled"));
      expect(events[result - 1]).toBe("status:");
      expect(events.slice(result + 1).filter((e) => e !== "status:")).toEqual([]);
    });

    it("says it is waiting while the API's rate limit holds a request, then goes on", async () => {
      let limited = true;
      const s = state({ "package.json": "{}" });
      api = await startProject(s, {
        getFile: () => {
          if (!limited) return { text: "{}" };
          limited = false;
          return { status: 429, json: { code: "rate_limited", message: "Too many requests." }, headers: { "retry-after": "60" } };
        },
      });
      const { t, events } = watched();
      await pull(["p_1", "out"], t.ctx);
      const wait = events.indexOf("status:Waiting 60 s for the API's rate limit…");
      expect(wait).toBeGreaterThan(events.indexOf("status:Pulling: file 1 of 1…"));
      expect(events[wait + 1]).toBe("status:");
      expect(t.sleeps).toEqual([60_000]);
      expect(readFileSync(join(tmp, "out/package.json"), "utf8")).toBe("{}");
    });

    it("clears the line when the pull fails", async () => {
      const s = state({ "logo.png": PNG }, ["logo.png"]);
      s.zip = [];
      api = await startProject(s);
      const { t, events } = watched();
      await expect(pull(["p_1", "out"], t.ctx)).rejects.toThrow(/lacks logo.png/);
      expect(events.at(-1)).toBe("status:");
    });

    it("statusLine rewrites one line on a terminal and is absent otherwise (piped output stays quiet)", () => {
      const written: string[] = [];
      const write = (s: string) => written.push(s);
      expect(statusLine({ isTTY: false, write })).toBeUndefined();
      expect(statusLine({ write })).toBeUndefined();
      const line = statusLine({ isTTY: true, write })!;
      line("Pulling: file 1 of 2…");
      line("");
      expect(written).toEqual(["\r\u001b[2KPulling: file 1 of 2…", "\r\u001b[2K"]);
    });
  });

  it("refuses a usage it does not know", async () => {
    await expect(pull([], testContext(tmp, "http://127.0.0.1:1").ctx)).rejects.toThrow("usage: kli pull");
    await expect(pull(["p_1", "--fast"], testContext(tmp, "http://127.0.0.1:1").ctx)).rejects.toThrow("usage: kli pull");
  });
});
