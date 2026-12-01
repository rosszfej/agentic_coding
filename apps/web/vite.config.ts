import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const API_TARGET = process.env.AC2_API_URL ?? "http://127.0.0.1:4310";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Consume @ac2/shared from source (no build step needed in dev).
  resolve: { conditions: ["source"] },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": API_TARGET,
      "/ws": { target: API_TARGET, ws: true },
    },
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
  },
});
