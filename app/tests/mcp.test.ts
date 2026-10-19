import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { APP_ROOT } from "../store.js";

test("existing MCP server still starts, keeps its original tools, and adds assistant tools", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "main.ts"],
    cwd: APP_ROOT,
    env: { ...process.env, JOB_ASSISTANT_DB: path.join(dir, "a.db"), JOB_SEARCH_MCP_DATA: path.join(dir, "jobs.json") } as Record<string, string>,
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const original of ["find_jobs", "evaluate_jobs", "show_board", "set_status", "bulk_status", "review_saved", "save_profile", "rescore_board", "clear_jobs", "whats_promising"])
      assert.ok(names.includes(original), `original tool missing: ${original}`);
    for (const added of ["assistant_list_jobs", "assistant_job_details", "assistant_track_job", "assistant_tracker", "assistant_run_search", "assistant_recruiter_emails", "assistant_prepare_cv_draft"])
      assert.ok(names.includes(added), `new tool missing: ${added}`);
    assert.ok(!names.some((n) => /send|reply|delete_email|apply_now/i.test(n)), "no send/apply tools may exist");
    const r: any = await client.callTool({ name: "assistant_tracker", arguments: {} });
    assert.equal(r.content[0].text, "[]");
    const e: any = await client.callTool({ name: "assistant_job_details", arguments: { job_id: 999 } });
    assert.equal(e.isError, true);
  } finally {
    await client.close();
  }
});
