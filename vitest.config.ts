import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    restoreMocks: true,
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
        plugins: [
          cloudflareTest({
            config: true,
            miniflare: {
              bindings: {
                THINGS_EMAIL: "user@example.com",
                THINGS_PASSWORD: "correct horse",
                THINGS_TIMEZONE: "America/New_York",
                THINGS_MCP_TOKEN: "test-token",
                THINGS_MCP_READ_TOKEN: "read-token",
                THINGS_ACCESS_TEAM: "https://team.example.com",
                THINGS_ACCESS_AUD: "test-audience",
                THINGS_WRITES: "1",
              },
              // Tests never reach the network: a request that escapes the fakes fails here.
              outboundService: () => new Response("tests never reach the network", { status: 599 }),
            },
          }),
        ],
        test: {
          name: "workers",
          include: ["src/runtime/cloudflare/**/*.test.ts"],
        },
      },
    ],
  },
});
