/**
 * Entry point for the local dashboard API.  npm run app  ->  http://127.0.0.1:8787
 * Binds to loopback only. Set JOB_ASSISTANT_PORT to change the port.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createApi } from "./api.js";
import { APP_ROOT, DEFAULT_DB_PATH, Store } from "./store.js";

// Optional local secrets/keys (git-ignored .env): JOOBLE_API_KEY, RAPIDAPI_KEY
try {
  process.loadEnvFile(path.join(APP_ROOT, ".env"));
} catch {
  /* no .env file */
}
const port = Number(process.env.JOB_ASSISTANT_PORT ?? 8787);
const store = new Store(DEFAULT_DB_PATH);
const dist = path.join(APP_ROOT, "dashboard", "dist");

const server = http.createServer(createApi({ store, staticDir: fs.existsSync(dist) ? dist : undefined }));
server.listen(port, "127.0.0.1", () => {
  console.error(`Job Assistant API listening on http://127.0.0.1:${port}  (db: ${path.basename(DEFAULT_DB_PATH)})`);
  if (!fs.existsSync(dist)) console.error("Dashboard build not found; run `npm run dashboard:build` or `npm run dashboard:dev`.");
});
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    server.close();
    store.close();
    process.exit(0);
  });
