import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      reporter: ["text-summary", "lcov"],
      include: ["src/**/*.ts"],
      exclude: ["**/*.test.ts", "src/core/testing/**", "src/runtime/cloudflare/**"],
    },
    projects: [
      {
        test: {
          name: "node",
          include: [
            "src/core/**/*.test.ts",
            "src/runtime/node/**/*.test.ts",
            "scripts/**/*.test.ts",
          ],
        },
      },
      {
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
        test: {
          name: "workers",
          include: ["src/runtime/cloudflare/**/*.test.ts"],
        },
      },
    ],
  },
});
