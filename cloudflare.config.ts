import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/runtime/cloudflare/worker.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "things3",
    compatibilityDate: "2026-12-01",
    entrypoint,
    observability: { enabled: true },
    env: {
      THINGS_EMAIL: bindings.secret(),
      THINGS_PASSWORD: bindings.secret(),
      THINGS_MCP_TOKEN: bindings.secret(),
      THINGS_TIMEZONE: bindings.secret(),
    },
    exports: {
      ThingsAccount: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
