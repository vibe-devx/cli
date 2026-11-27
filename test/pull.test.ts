// `kliezer pull` (C28-F4-CL-3; hub C28 F4 AC2 and the pulled-path abuse cases) against the fake API: text files from the
// file route, binary and large ones from the code zip, all at the listing's version; a hostile path, a link in the
// destination or in the zip, and a folder that is another project's are refused with nothing written.
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pull } from "../src/commands/pull.js";
import { writeProjectFile } from "../src/project-file.js";
import { testContext, type FakeApi } from "./fake-api.js";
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
  it("AC2: writes text files from the file route, binary ones from the zip, and .kliezer/project.json, all at the listing's version", async () => {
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
      `GET /api/v1/projects/p_1/file?path=index.html&version=${V1}`,
      `GET /api/v1/projects/p_1/file?path=src/App.jsx&version=${V1}`,
      `GET /api/v1/projects/p_1/file?path=public/logo.png&version=${V1}`,
      `GET /api/v1/projects/p_1/code.zip?version=${V1}`,
    ]);
  });

  it("takes a text file over the route's 1 MB from the zip, never the cut text", async () => {
    const big = "x".repeat(1024 * 1024 + 10);
    api = await startProject(state({ "big.txt": big }));
    await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
    expect(readFileSync(join(tmp, "out/big.txt"), "utf8")).toBe(big);
    expect(routes()).toContain(`GET /api/v1/projects/p_1/code.zip?version=${V1}`);
  });

  it("a text route answer that is not the listed size (not UTF-8) comes from the zip", async () => {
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

    it("this project's own folder is pulled again without --force", async () => {
      api = await startProject(state({ "a.txt": "1" }));
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
      writeFileSync(join(tmp, "out/a.txt"), "edited");
      await pull(["p_1", "out"], testContext(tmp, api.host).ctx);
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

  it("refuses a usage it does not know", async () => {
    await expect(pull([], testContext(tmp, "http://127.0.0.1:1").ctx)).rejects.toThrow("usage: kliezer pull");
    await expect(pull(["p_1", "--fast"], testContext(tmp, "http://127.0.0.1:1").ctx)).rejects.toThrow("usage: kliezer pull");
  });
});
