import { defineConfig } from "vitest/config";

// Tests in `test/`; every temp dir of a run lands under one `kliezer-run-*` folder, removed when the run ends
// (vitest.global-setup.ts).
export default defineConfig({
  test: {
    globalSetup: ["./vitest.global-setup.ts"],
  },
});
