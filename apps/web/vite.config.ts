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
    // changeOrigin: the API only answers to its own Host (SPEC §12.1); the browser's Origin
    // stays the Vite origin, which the server accepts outside production.
    proxy: {
      "/api": { target: API_TARGET, changeOrigin: true },
      "/ws": { target: API_TARGET, ws: true, changeOrigin: true },
    },
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
  },
});
