import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": "http://127.0.0.1:8000", "/mcp": "http://127.0.0.1:8000" },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    maxWorkers: 2,
    pool: "threads",
    coverage: {
      thresholds: { statements: 90, branches: 90, lines: 90 },
      exclude: ["src/main.tsx", "src/test-setup.ts"],
    },
  },
});
