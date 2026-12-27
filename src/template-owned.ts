// The builder's `TEMPLATE_OWNED_FILES` (`@builder/template` `src/owned.ts`): the platform puts the template's own copy of
// each in every version, so a push leaves them out and names an edited one (`changedLeftOut`). A path missing
// here is sent, thrown away by the platform and then taken for pushed, so the next pull writes over the edit without a word
// (audit CL-ALL-02): `contracts/template-owned.json` is the pinned copy of the builder's list this one must equal.
export const TEMPLATE_OWNED = [
  "src/api/http-backend.js",
  "src/api/session.js",
  "src/api/local-backend.js",
  "src/api/client.js",
  "src/components/AiNotice.jsx",
  "scripts/notices.js",
  "scripts/licence-texts.js",
  "src/components/PrivacyLink.jsx",
  "scripts/routes.js",
];

const owned = TEMPLATE_OWNED.map((p) => p.toLowerCase());

/** A template-owned file, or a path under a folder of that name; in any case, as the builder. */
export function templateOwned(path: string): boolean {
  const lower = path.toLowerCase();
  return owned.some((o) => lower === o || lower.startsWith(`${o}/`));
}
