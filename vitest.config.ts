import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        // In workerd, where the Worker lives: its crypto and HTMLRewriter are the real ones.
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
        test: { name: "worker", include: ["worker/**/*.test.ts"] },
      },
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"] } },
      { test: { name: "site", include: ["test/**/*.test.ts"] } },
    ],
  },
});
