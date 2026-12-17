import { defineConfig } from "vitest/config";

// Unit tests for browser-side logic that needs no DOM (protocol builders, hardware flows with mock adapters).
export default defineConfig({
  resolve: { conditions: ["development"] },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
