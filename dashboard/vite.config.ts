import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

// Dev: the UI runs on :5173 and proxies /api to the local API on :8787. Build output goes to dashboard/dist,
// which the API server serves directly (single process, single port).
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: { port: 5173, host: "127.0.0.1", proxy: { "/api": "http://127.0.0.1:8787" } },
  build: { outDir: path.join(import.meta.dirname, "dist"), emptyOutDir: true },
});
