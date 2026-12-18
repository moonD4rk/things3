import { defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/runtime/cloudflare/worker.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "things3",
    compatibilityDate: "2026-12-01",
    entrypoint,
    observability: { enabled: true },
    workersDev: true,
    previewUrls: true,
    exports: {
      ThingsAccount: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
