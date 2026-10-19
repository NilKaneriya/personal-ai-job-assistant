/**
 * MCP adapter for the Personal AI Job Assistant database. Registered ADDITIVELY onto the existing server by main.ts
 * (the original tools are untouched). Thin wrappers only: all logic lives in store/discovery/cv/gmail modules.
 * Safety: no tool submits applications, sends email/messages, or modifies Gmail.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { draftTailoredCv } from "./cv.js";
import { searchJobs } from "./discovery.js";
import { APPLICATION_STATUSES } from "./schema.js";
import { Store } from "./store.js";

let store: Store | null = null;
const db = () => (store ??= new Store());
const text = (t: unknown): CallToolResult => ({ content: [{ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, null, 2) }] });
const fail = (e: unknown): CallToolResult => ({ isError: true, content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }] });
const wrap = <A,>(fn: (a: A) => Promise<unknown> | unknown) => async (a: A): Promise<CallToolResult> => {
  try {
    return text(await fn(a));
  } catch (e) {
    return fail(e);
  }
};

export function registerAssistantTools(server: McpServer) {
  server.registerTool(
    "assistant_list_jobs",
    {
      title: "List assistant jobs",
      description: "List jobs in the Personal Job Assistant SQLite database with match scores. Salary 'unknown' means the source did not advertise one.",
      inputSchema: { q: z.string().optional(), min_score: z.number().optional(), saved_only: z.boolean().optional(), limit: z.number().int().min(1).max(50).optional() },
    },
    wrap(({ q, min_score, saved_only, limit }: any) =>
      db()
        .listJobs({ q, minScore: min_score, savedOnly: saved_only, limit: limit ?? 20 })
        .jobs.map((j) => ({ id: j.id, title: j.title, company: j.company, location: j.location, salary: j.salaryKind === "advertised" ? j.salaryText : "unknown", score: j.score, status: j.applicationStatus, url: j.applyUrl ?? j.sourceUrl })),
    ),
  );

  server.registerTool(
    "assistant_job_details",
    { title: "Job details and match explanation", description: "Full job record plus the explainable match breakdown (matched/missing/uncertain items).", inputSchema: { job_id: z.number().int() } },
    wrap(({ job_id }: any) => {
      const job = db().getJob(job_id);
      if (!job) throw new Error("job not found");
      return { job, match: db().getMatch(job_id)?.explanation ?? null, sources: db().getJobSources(job_id) };
    }),
  );

  server.registerTool(
    "assistant_run_search",
    {
      title: "Run UAE job discovery",
      description: "Query permitted public job feeds (no LinkedIn scraping) for roles matching the stored profile; dedupes into SQLite and scores matches.",
      inputSchema: { query: z.string().optional() },
    },
    wrap(({ query }: any) => searchJobs(db(), { query })),
  );

  server.registerTool(
    "assistant_track_job",
    {
      title: "Track a job / update status",
      description: "Add a job to the application tracker or change its status. Use 'applied_manually' only after the USER has applied themselves; this tool never applies.",
      inputSchema: { job_id: z.number().int(), status: z.enum(APPLICATION_STATUSES).optional(), notes: z.string().max(5000).optional() },
    },
    wrap(({ job_id, status, notes }: any) => {
      const t = db().trackJob(job_id, status ?? "discovered");
      if (!t.created || notes) db().updateApplication(t.id, { status, notes });
      return { applicationId: t.id, created: t.created };
    }),
  );

  server.registerTool(
    "assistant_tracker",
    { title: "Application tracker", description: "All tracked applications with status, dates and scores.", inputSchema: {} },
    wrap(() => db().listApplications()),
  );

  server.registerTool(
    "assistant_recruiter_emails",
    { title: "Recruiter email summaries", description: "Stored metadata/snippet summaries of job-related emails (read-only Gmail sync done via the dashboard).", inputSchema: { needs_review_only: z.boolean().optional() } },
    wrap(({ needs_review_only }: any) => db().listEmails({ needsReviewOnly: needs_review_only }).map((e) => ({ id: e.id, category: e.category, summary: e.summary, receivedAt: e.receivedAt, application: e.jobTitle ? `${e.jobTitle} @ ${e.jobCompany}` : null, gmailUrl: e.gmailUrl }))),
  );

  server.registerTool(
    "assistant_prepare_cv_draft",
    { title: "Prepare tailored CV draft", description: "Create a DRAFT tailored CV (no invented content) for a job from an uploaded original CV. The user reviews/edits it in the dashboard.", inputSchema: { job_id: z.number().int(), cv_id: z.number().int() } },
    wrap(({ job_id, cv_id }: any) => draftTailoredCv(db(), job_id, cv_id)),
  );
}
