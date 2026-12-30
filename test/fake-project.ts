// One project on the fake API (C28-F4-CL-3): its head version's files behind the file, listing and code-zip routes as
// the platform serves them (text from the file route, `415 binary` for a binary file, the files in the zip under one
// root folder beside the export's own `.env`, `.npmrc` and `EXPORT.md`), and the push routes with handlers a test can replace.
import { KEY, makeZip, project, startFakeApi, type Answer, type FakeApi, type Handler } from "./fake-api.js";

export const V1 = "1".repeat(40);
export const V2 = "2".repeat(40);

export interface ProjectState {
  id: string;
  name: string;
  version: string | null;
  files: Map<string, Buffer>;
  /** Paths the file route answers `415 binary` for. */
  binary: Set<string>;
  /** Paths whose mode is 100755 (the zip's external attributes say 0755). */
  executable: Set<string>;
  /** Overrides of the listing (a hostile server's paths). */
  listing?: Array<{ path: string; size: number }>;
  /** Overrides of the zip's entries. */
  zip?: Parameters<typeof makeZip>[0];
}

export function state(files: Record<string, string | Buffer>, binary: string[] = [], executable: string[] = []): ProjectState {
  return {
    id: "p_1",
    name: "Shop Tool",
    version: V1,
    files: new Map(Object.entries(files).map(([p, d]) => [p, Buffer.from(d)])),
    binary: new Set(binary),
    executable: new Set(executable),
  };
}

const TEXT_MAX = 1024 * 1024;

export async function startProject(s: ProjectState, extra: Record<string, Handler> = {}): Promise<FakeApi> {
  const wrongVersion = (v: string | null): Answer | null =>
    v === s.version ? null : { status: 404, json: { code: "version_not_found", message: `fake: version ${v} is not ${s.version}` } };
  return startFakeApi(KEY, {
    // As the platform: an id it does not know (a project's name too) is `404 project_not_found`.
    getProject: ({ params }) =>
      params.id === s.id ? { json: { ...project(s.id, s.name), head_version: s.version } } : { status: 404, json: { code: "project_not_found", message: "Project not found" } },
    listProjects: () => ({ json: { projects: [{ ...project(s.id, s.name), head_version: s.version }], next: null } }),
    listFiles: ({ query }) => {
      if (query.has("version")) return { status: 400, json: { message: "fake: pull asks for the newest" } };
      return { json: { version: s.version, files: s.listing ?? [...s.files].map(([path, d]) => ({ path, size: d.length })) } };
    },
    getFile: ({ query }) => {
      const bad = wrongVersion(query.get("version"));
      if (bad) return bad;
      const path = query.get("path")!;
      const d = s.files.get(path);
      if (!d) return { status: 404, json: { code: "file_not_found", message: "no file" } };
      if (s.binary.has(path)) return { status: 415, json: { code: "binary", message: "Binary file" } };
      return d.length > TEXT_MAX ? { text: d.subarray(0, TEXT_MAX).toString("utf8"), headers: { "x-truncated": "true" } } : { text: d.toString("utf8") };
    },
    downloadCode: ({ query }) => {
      const bad = wrongVersion(query.get("version"));
      if (bad) return bad;
      const root = `${s.id}-${s.version!.slice(0, 7)}`;
      const entries = s.zip ?? [
        // The builder's `exported()`: the version's own root `.env*`, `.npmrc` and `EXPORT.md` give way to the export's, and
        // the top-level `attachments/` and `.packages/` are left out.
        ...[...s.files]
          .filter(([path]) => !["attachments", ".packages"].includes(path.split("/")[0]!))
          .filter(([path]) => !/^(\.env(\.[^/]*)?|\.npmrc|EXPORT\.md)$/.test(path))
          .map(([path, data]) => ({ path: `${root}/${path}`, data, mode: s.executable.has(path) ? 0o755 : 0o644 })),
        { path: `${root}/.env`, data: "VITE_API_URL=https://p-1.kliezer.app\n" },
        { path: `${root}/.npmrc`, data: "legacy-peer-deps=true\n" },
        { path: `${root}/EXPORT.md`, data: "# export\n" },
      ];
      return { zip: makeZip(entries) };
    },
    ...extra,
  });
}
