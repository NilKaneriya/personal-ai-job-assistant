/**
 * Local HTTP API (node:http, JSON). Bound to 127.0.0.1 by server.ts. This layer only validates input and routes;
 * business logic lives in store / discovery / cv / gmail modules (shared with the MCP adapters).
 */
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { browserStatus, openInProfile, setSignedIn } from "./browser.js";
import { buildDrafts, extractAndStore, manualLinks } from "./contacts.js";
import { defaultProfile, SEED_JOBS } from "./defaults.js";
import { rescoreAll, scoreJob, searchJobs, SOURCE_NAMES, type SearchOptions } from "./discovery.js";
import { CV_TEMPLATES, cvFileName, draftTailoredCv, finalizeTailored, isTemplateId, MAX_CV_BYTES, previewHtml, renderAndStore, updateDraft, uploadCv, type TailoredContent } from "./cv.js";
import { checkGmail, gmailFileStatus, GmailError, liveFetcher, syncEmails, type GmailFetcher } from "./gmail.js";
import { importLegacyJobs, verifyLegacyImport } from "./legacy.js";
import { APPLICATION_STATUSES, STATUS_LABELS, type ApplicationStatus } from "./schema.js";
import { APP_ROOT, NotFoundError, ValidationError, type Profile, type Store } from "./store.js";

export interface ApiDeps {
  store: Store;
  gmailFetcher?: GmailFetcher;
  search?: (store: Store, opts: SearchOptions) => ReturnType<typeof searchJobs>;
  legacyFile?: string;
  staticDir?: string;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const LOCAL_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(status === 413 ? { Connection: "close" } : {}), // unread request body remains; do not reuse this socket
  });
  res.end(text);
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, `Request body too large (max ${Math.round(limit / 1024 / 1024)} MB)`);
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJson<T = any>(req: IncomingMessage): Promise<T> {
  const buf = await readBody(req, 1024 * 1024);
  if (!buf.length) return {} as T;
  try {
    return JSON.parse(buf.toString("utf-8"));
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
}

const int = (v: unknown, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `Invalid ${name}`);
  return n;
};
const strList = (v: unknown, name: string, max = 100): string[] => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string") || v.length > max) throw new HttpError(400, `${name} must be an array of strings`);
  return v.map((s: string) => s.trim()).filter(Boolean);
};
const optNum = (v: unknown, name: string): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `Invalid ${name}`);
  return n;
};

function parseProfile(b: any, current: Omit<Profile, "updatedAt">): Omit<Profile, "updatedAt"> {
  const boards = b.companyBoards ?? current.companyBoards;
  const slug = (l: string[]) => l.filter((s) => /^[a-z0-9][a-z0-9_-]{0,60}$/i.test(s));
  return {
    fullName: b.fullName === undefined ? current.fullName : (String(b.fullName ?? "").trim() || null),
    headline: b.headline === undefined ? current.headline : (String(b.headline ?? "").trim() || null),
    location: String(b.location ?? current.location).trim().slice(0, 120) || current.location,
    yearsExperience: b.yearsExperience === undefined ? current.yearsExperience : optNum(b.yearsExperience, "yearsExperience"),
    skills: b.skills === undefined ? current.skills : strList(b.skills, "skills", 200),
    primaryRoles: b.primaryRoles === undefined ? current.primaryRoles : strList(b.primaryRoles, "primaryRoles"),
    secondaryRoles: b.secondaryRoles === undefined ? current.secondaryRoles : strList(b.secondaryRoles, "secondaryRoles"),
    primaryKeywords: b.primaryKeywords === undefined ? current.primaryKeywords : strList(b.primaryKeywords, "primaryKeywords"),
    secondaryKeywords: b.secondaryKeywords === undefined ? current.secondaryKeywords : strList(b.secondaryKeywords, "secondaryKeywords"),
    salaryPrimaryMin: b.salaryPrimaryMin === undefined ? current.salaryPrimaryMin : optNum(b.salaryPrimaryMin, "salaryPrimaryMin"),
    salarySecondaryMin: b.salarySecondaryMin === undefined ? current.salarySecondaryMin : optNum(b.salarySecondaryMin, "salarySecondaryMin"),
    currency: String(b.currency ?? current.currency).trim().toUpperCase().slice(0, 3) || current.currency,
    preferUae: b.preferUae === undefined ? current.preferUae : !!b.preferUae,
    acceptRemote: b.acceptRemote === undefined ? current.acceptRemote : !!b.acceptRemote,
    acceptRelocation: b.acceptRelocation === undefined ? current.acceptRelocation : !!b.acceptRelocation,
    companyBoards: {
      greenhouse: slug(strList(boards.greenhouse, "companyBoards.greenhouse")),
      lever: slug(strList(boards.lever, "companyBoards.lever")),
      ashby: slug(strList(boards.ashby, "companyBoards.ashby")),
    },
    isPlaceholder: b.isPlaceholder === undefined ? current.isPlaceholder : !!b.isPlaceholder,
  };
}

type Ctx = { req: IncomingMessage; res: ServerResponse; url: URL; params: string[]; deps: ApiDeps };
type Handler = (c: Ctx) => Promise<unknown> | unknown;
const routes: { method: string; re: RegExp; h: Handler; raw?: boolean }[] = [];
const route = (method: string, pattern: string, h: Handler, raw = false) => {
  routes.push({ method, re: new RegExp(`^${pattern.replace(/:id/g, "(\\d+)")}$`), h, raw });
};

export function createApi(deps: ApiDeps) {
  const { store } = deps;
  const profileOrDefault = () => store.getProfile() ?? { ...defaultProfile(), updatedAt: "" };
  const legacyFile = deps.legacyFile ?? path.join(APP_ROOT, "data", "jobs.json");
  const gmailFetch = deps.gmailFetcher ?? liveFetcher;

  routes.length = 0;

  route("GET", "/api/health", () => ({ ok: true }));

  route("GET", "/api/status", async () => {
    const gm = gmailFileStatus();
    const runs = store.listRuns(5);
    return {
      app: "Personal AI Job Assistant",
      node: process.version,
      database: { schemaVersion: store.schemaVersion(), file: path.basename(store.path) },
      sources: SOURCE_NAMES,
      lastRuns: runs,
      gmail: gm,
      legacyJsonPresent: fs.existsSync(legacyFile),
      aiProvider: "none (deterministic matching only; no API key required)",
      safety: ["Applications are never submitted automatically", "Gmail is read-only", "No messages are ever sent"],
    };
  });

  route("GET", "/api/statuses", () => APPLICATION_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })));

  route("GET", "/api/overview", () => store.overview());

  // ----- profile -----
  route("GET", "/api/profile", () => ({ profile: store.getProfile() ?? { ...defaultProfile(), updatedAt: null }, saved: !!store.getProfile() }));
  route("PUT", "/api/profile", async ({ req }) => {
    const b = await readJson(req);
    const cur = store.getProfile() ?? defaultProfile();
    const saved = store.saveProfile(parseProfile(b, cur));
    const rescored = rescoreAll(store);
    return { profile: saved, rescored };
  });

  // ----- jobs -----
  route("GET", "/api/jobs", ({ url }) => {
    const q = url.searchParams;
    const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined);
    const sort = q.get("sort");
    return store.listJobs({
      q: q.get("q") || undefined,
      location: q.get("location") || undefined,
      roles: q.get("roles") ? q.get("roles")!.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
      minSalary: num("minSalary"),
      currency: q.get("currency") || undefined,
      salaryKnownOnly: q.get("salaryKnownOnly") === "1",
      postedWithinDays: num("postedWithinDays"),
      source: q.get("source") || undefined,
      savedOnly: q.get("savedOnly") === "1",
      minScore: num("minScore"),
      includeSeed: q.get("includeSeed") === "0" ? false : undefined,
      sort: sort === "recent" || sort === "salary" || sort === "company" || sort === "score" ? sort : undefined,
      limit: num("limit"),
      offset: num("offset"),
    });
  });

  route("GET", "/api/jobs/:id", ({ params }) => {
    const id = int(params[0], "id");
    const job = store.getJob(id);
    if (!job) throw new NotFoundError("job");
    const app = store.listApplications().find((a) => a.jobId === id) ?? null;
    return {
      job,
      sources: store.getJobSources(id),
      match: store.getMatch(id),
      application: app,
      history: app ? store.getApplicationHistory(app.id) : [],
      tailoredCvs: store.listTailoredCvs(id).map(({ content: _c, ...rest }) => rest),
      missingFields: [
        ...(job.salaryKind === "unknown" ? ["salary"] : []),
        ...(!job.postedAt ? ["posting date"] : []),
        ...(!job.location ? ["location"] : []),
        ...(!job.description ? ["description"] : []),
      ],
    };
  });

  route("POST", "/api/jobs/search", async ({ req }) => {
    const b = await readJson(req);
    const sources = strList(b.sources, "sources", 20).filter((s) => (SOURCE_NAMES as readonly string[]).includes(s));
    const query = typeof b.query === "string" && b.query.trim() ? b.query.trim().slice(0, 80) : undefined;
    return (deps.search ?? searchJobs)(store, { query, sources });
  });

  route("POST", "/api/jobs/rescore", () => ({ rescored: rescoreAll(store) }));

  route("POST", "/api/jobs/:id/save", async ({ req, params }) => {
    const b = await readJson(req);
    const id = int(params[0], "id");
    store.setSaved(id, b.saved !== false);
    return { saved: b.saved !== false };
  });

  route("POST", "/api/jobs/:id/track", async ({ req, params }) => {
    const b = await readJson(req);
    const id = int(params[0], "id");
    const status = (b.status ?? "discovered") as ApplicationStatus;
    if (!APPLICATION_STATUSES.includes(status)) throw new HttpError(400, "Invalid status");
    return store.trackJob(id, status);
  });

  route("POST", "/api/jobs/:id/rescore", ({ params }) => {
    const id = int(params[0], "id");
    scoreJob(store, id, profileOrDefault());
    return store.getMatch(id);
  });

  // ----- applications -----
  route("GET", "/api/applications", () => store.listApplications());
  route("GET", "/api/applications/:id/history", ({ params }) => store.getApplicationHistory(int(params[0], "id")));
  route("PATCH", "/api/applications/:id", async ({ req, params }) => {
    const b = await readJson(req);
    const id = int(params[0], "id");
    const date = (v: unknown) => {
      if (v === undefined) return undefined;
      if (v === null || v === "") return null;
      const t = Date.parse(String(v));
      if (Number.isNaN(t)) throw new HttpError(400, "Invalid date");
      return new Date(t).toISOString();
    };
    store.updateApplication(id, {
      status: b.status,
      notes: b.notes === undefined ? undefined : String(b.notes ?? "").slice(0, 5000) || null,
      appliedAt: date(b.appliedAt),
      interviewAt: date(b.interviewAt),
      note: typeof b.note === "string" ? b.note.slice(0, 500) : undefined,
    });
    return { ok: true };
  });
  // Drafts are stored text only. Nothing in this app can send a message.
  route("POST", "/api/applications/:id/drafts", async ({ req, params }) => {
    const b = await readJson(req);
    if (typeof b.body !== "string" || !b.body.trim()) throw new HttpError(400, "Draft body is required");
    return { id: store.addDraftMessage({ applicationId: int(params[0], "id"), subject: typeof b.subject === "string" ? b.subject.slice(0, 200) : undefined, body: b.body.slice(0, 10000) }), isDraft: true, sent: false };
  });


  // ----- contacts & outreach (drafts only; nothing is ever sent) -----
  route("GET", "/api/jobs/:id/contacts", ({ params }) => {
    const id = int(params[0], "id");
    const job = store.getJob(id);
    if (!job) throw new NotFoundError("job");
    extractAndStore(store, id);
    return {
      contacts: store.listJobContacts(id),
      links: manualLinks(job),
      drafts: buildDrafts(job, store.getProfile(), store.getMatch(id)?.explanation ?? null),
      outreach: store.listOutreach(id),
      note: "Contacts are only those published in the posting. Links are for you to open manually. Nothing is sent by this app.",
    };
  });
  route("POST", "/api/jobs/:id/outreach", async ({ req, params }) => {
    const b = await readJson(req);
    if (!["email", "linkedin", "whatsapp", "other"].includes(b.channel)) throw new HttpError(400, "Invalid channel");
    if (typeof b.body !== "string" || !b.body.trim()) throw new HttpError(400, "Body is required");
    const id = store.addOutreach({
      jobId: int(params[0], "id"), channel: b.channel, body: b.body.slice(0, 5000),
      subject: typeof b.subject === "string" ? b.subject.slice(0, 200) : null, target: typeof b.target === "string" ? b.target.slice(0, 200) : null,
    });
    return { id, status: "draft", sent: false };
  });
  route("GET", "/api/outreach", () => store.listOutreach());
  route("PATCH", "/api/outreach/:id", async ({ req, params }) => {
    const b = await readJson(req);
    if (b.status !== undefined && !["draft", "contacted", "replied", "closed"].includes(b.status)) throw new HttpError(400, "Invalid status");
    store.updateOutreach(int(params[0], "id"), {
      body: typeof b.body === "string" ? b.body.slice(0, 5000) : undefined,
      subject: b.subject === undefined ? undefined : String(b.subject ?? "").slice(0, 200) || null,
      target: b.target === undefined ? undefined : String(b.target ?? "").slice(0, 200) || null,
      status: b.status,
      followUpDays: b.followUpDays === undefined ? undefined : Number(b.followUpDays) || null,
    });
    return { ok: true };
  });

  // ----- CV -----
  route("GET", "/api/cv", () => store.listCvs());
  route(
    "POST",
    "/api/cv/upload",
    async ({ req }) => {
      const name = decodeURIComponent(String(req.headers["x-filename"] ?? "cv.docx"));
      const buf = await readBody(req, MAX_CV_BYTES + 1024);
      const isTest = req.headers["x-test-data"] === "1";
      return uploadCv(store, name, buf, isTest);
    },
    true,
  );
  route("GET", "/api/cv/:id/text", ({ params }) => {
    const cv = store.getCv(int(params[0], "id"));
    if (!cv) throw new NotFoundError("cv");
    return { id: cv.id, filename: cv.filename, isTestData: cv.isTestData, text: cv.text };
  });
  route("POST", "/api/jobs/:id/tailor", async ({ req, params }) => {
    const b = await readJson(req);
    return draftTailoredCv(store, int(params[0], "id"), int(b.cvId, "cvId"));
  });
  // One click: tailored CV (reuses the latest for this job) rendered on the original template, job tracked, apply link returned.
  // The app never submits anything: the user finishes the application on the employer/job-board site.
  route("POST", "/api/jobs/:id/apply-prep", async ({ req, params }) => {
    const b = await readJson(req);
    const jobId = int(params[0], "id");
    const job = store.getJob(jobId);
    if (!job) throw new NotFoundError("job");
    const cvs = store.listCvs() as { id: number; isTestData: boolean }[];
    const cvId = b.cvId ? int(b.cvId, "cvId") : (cvs.find((c) => !c.isTestData) ?? cvs[0])?.id;
    if (!cvId) throw new HttpError(400, "Upload your original CV first (CV and Documents).");
    const existing = store.listTailoredCvs(jobId) as { id: number; status: string; content: TailoredContent }[];
    const cur = existing[0];
    // A finalized CV is immutable: choosing a different template then makes a new version instead of being ignored.
    const needsNew = !!cur && cur.status === "final" && isTemplateId(b.template) && (cur.content.template ?? "original") !== b.template;
    const tailoredId = cur && !b.regenerate && !needsNew ? cur.id : draftTailoredCv(store, jobId, cvId).id;
    if (isTemplateId(b.template)) {
      const cur = store.getTailoredCv(tailoredId)!;
      if (cur.status === "draft") store.updateTailoredCv(tailoredId, { content: { ...cur.content, template: b.template } });
    }
    if (b.final) await finalizeTailored(store, tailoredId); // Apply: no DRAFT banner, truthfulness guard still enforced
    else await renderAndStore(store, tailoredId);
    const applicationId = store.trackJob(jobId, "shortlisted").id; // no-op if already tracked
    return { tailoredId, applicationId, downloadUrl: `/api/tailored/${tailoredId}/download`, applyUrl: job.applyUrl ?? job.sourceUrl ?? null };
  });
  // ----- persistent portal sign-in (dedicated browser profile; no passwords stored) -----
  route("GET", "/api/browser", () => browserStatus());
  route("POST", "/api/browser/open", async ({ req }) => {
    const b = await readJson(req);
    return openInProfile({ url: typeof b.url === "string" ? b.url : undefined, portal: typeof b.portal === "string" ? b.portal : undefined });
  });
  route("POST", "/api/browser/signed-in", async ({ req }) => {
    const b = await readJson(req);
    setSignedIn(String(b.portal), b.signedIn !== false);
    return browserStatus();
  });
  // Add skills the posting asks for that are missing from the profile/CV. Only on explicit confirmation that the user
  // genuinely has them: they go into the profile skills + the skills list of a fresh draft. No work-history is invented.
  route("POST", "/api/jobs/:id/skills", async ({ req, params }) => {
    const b = await readJson(req);
    const jobId = int(params[0], "id");
    if (!store.getJob(jobId)) throw new NotFoundError("job");
    if (b.confirm !== true) throw new HttpError(400, "Confirm that you genuinely have these skills before adding them.");
    const add = strList(b.skills, "skills", 30).map((s) => s.trim().slice(0, 40)).filter(Boolean);
    if (!add.length) throw new HttpError(400, "Select at least one skill");
    const prof = profileOrDefault();
    const have = new Set(prof.skills.map((s) => s.toLowerCase()));
    const skills = [...prof.skills, ...add.filter((s) => !have.has(s.toLowerCase()))];
    const { updatedAt: _u, ...rest } = prof as Profile & { updatedAt?: string };
    store.saveProfile({ ...rest, skills });
    const rescored = rescoreAll(store);
    // Refresh this job's tailored CV (new draft version) so the added skills appear, keeping the chosen template.
    const prev = (store.listTailoredCvs(jobId) as { id: number; baseCvId: number; content: TailoredContent }[])[0];
    let tailoredId: number | null = null;
    if (prev) {
      tailoredId = draftTailoredCv(store, jobId, prev.baseCvId).id;
      const cur = store.getTailoredCv(tailoredId)!;
      if (prev.content.template) store.updateTailoredCv(tailoredId, { content: { ...cur.content, template: prev.content.template } });
    }
    return { skills, added: add, rescored, tailoredId };
  });
  route("GET", "/api/cv/templates", () => CV_TEMPLATES);
  // Live HTML preview of the exact DOCX. Optional body {content} previews unsaved editor changes without saving them.
  route("POST", "/api/tailored/:id/preview", async ({ req, params }) => {
    const id = int(params[0], "id");
    const t = store.getTailoredCv(id);
    if (!t) throw new NotFoundError("tailored cv");
    const b = await readJson(req);
    const content = (b.content && Array.isArray((b.content as TailoredContent).sections) ? b.content : t.content) as TailoredContent;
    if (content.template !== undefined && !isTemplateId(content.template)) throw new HttpError(400, "Unknown CV template");
    const cv = store.getCv(t.baseCvId)!;
    return { html: await previewHtml(content, t.status, cv), template: content.template ?? "original", fileName: cvFileName(content, store.getProfile()?.fullName) };
  });
  route("GET", "/api/tailored", ({ url }) => store.listTailoredCvs(url.searchParams.get("jobId") ? int(url.searchParams.get("jobId"), "jobId") : undefined));
  route("GET", "/api/tailored/:id", ({ params }) => {
    const t = store.getTailoredCv(int(params[0], "id"));
    if (!t) throw new NotFoundError("tailored cv");
    return t;
  });
  route("PUT", "/api/tailored/:id", async ({ req, params }) => {
    const b = await readJson<{ content: TailoredContent }>(req);
    if (!b.content || !Array.isArray(b.content.sections)) throw new HttpError(400, "content is required");
    updateDraft(store, int(params[0], "id"), b.content);
    return store.getTailoredCv(int(params[0], "id"));
  });
  route("POST", "/api/tailored/:id/render", async ({ params }) => {
    const id = int(params[0], "id");
    await renderAndStore(store, id);
    return { ok: true, downloadUrl: `/api/tailored/${id}/download` };
  });
  route("POST", "/api/tailored/:id/finalize", async ({ params }) => {
    const id = int(params[0], "id");
    await finalizeTailored(store, id);
    return { ok: true, downloadUrl: `/api/tailored/${id}/download` };
  });

  // ----- email (read-only) -----
  route("GET", "/api/emails", ({ url }) => store.listEmails({ needsReviewOnly: url.searchParams.get("needsReview") === "1" }));
  route("POST", "/api/emails/sync", async () => {
    try {
      return await syncEmails(store, gmailFetch);
    } catch (e) {
      if (e instanceof GmailError) throw new HttpError(e.code === "timeout" ? 504 : 502, `Gmail: ${e.message} [${e.code}]`);
      throw e;
    }
  });
  route("POST", "/api/emails/check", async () => {
    try {
      await checkGmail();
      return { ok: true };
    } catch (e) {
      if (e instanceof GmailError) throw new HttpError(502, `Gmail: ${e.message} [${e.code}]`);
      throw e;
    }
  });
  route("PATCH", "/api/emails/:id", async ({ req, params }) => {
    const b = await readJson(req);
    store.markEmailReviewed(int(params[0], "id"), b.reviewed !== false);
    return { ok: true };
  });

  // ----- seed + legacy migration -----
  route("POST", "/api/seed", () => {
    let n = 0;
    for (const j of SEED_JOBS) {
      const r = store.upsertJob({ ...j, isSeed: true });
      if (r.created) n++;
      scoreJob(store, r.id, profileOrDefault());
    }
    return { created: n };
  });
  route("DELETE", "/api/seed", () => ({ deleted: store.deleteSeedData() }));
  route("POST", "/api/migrate/legacy", () => {
    const report = importLegacyJobs(store, legacyFile);
    rescoreAll(store);
    return report;
  });
  route("GET", "/api/migrate/legacy/verify", () => verifyLegacyImport(store, legacyFile));

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      // Local-only: reject foreign Host headers (DNS rebinding) and cross-origin browser requests.
      if (!LOCAL_HOST_RE.test(String(req.headers.host ?? ""))) throw new HttpError(403, "Forbidden host");
      const origin = req.headers.origin;
      if (origin) {
        let ok = false;
        try {
          ok = LOCAL_HOST_RE.test(new URL(origin).host);
        } catch {
          /* invalid origin */
        }
        if (!ok) throw new HttpError(403, "Forbidden origin");
      }

      if (url.pathname.startsWith("/api/")) {
        const dl = url.pathname.match(/^\/api\/tailored\/(\d+)\/download$/);
        if (dl && req.method === "GET") {
          const t = store.getTailoredCv(Number(dl[1]));
          if (!t?.docxPath || !fs.existsSync(t.docxPath)) throw new NotFoundError("document (render it first)");
          const data = fs.readFileSync(t.docxPath);
          res.writeHead(200, {
            "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "Content-Disposition": `attachment; filename="${cvFileName(t.content, store.getProfile()?.fullName)}"`,
            "Content-Length": data.length,
          });
          return res.end(data);
        }
        for (const r of routes) {
          if (r.method !== req.method) continue;
          const m = url.pathname.match(r.re);
          if (!m) continue;
          const out = await r.h({ req, res, url, params: m.slice(1), deps });
          return send(res, 200, out);
        }
        throw new HttpError(404, "Unknown endpoint");
      }

      // Static dashboard (production build), with SPA fallback.
      if (deps.staticDir && (req.method === "GET" || req.method === "HEAD")) {
        const root = path.resolve(deps.staticDir);
        let file = path.resolve(root, "." + decodeURIComponent(url.pathname));
        if (!file.startsWith(root)) throw new HttpError(403, "Forbidden");
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, "index.html");
        if (fs.existsSync(file)) {
          res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
          return res.end(fs.readFileSync(file));
        }
      }
      throw new HttpError(404, "Not found");
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: e.message });
      if (e instanceof NotFoundError) return send(res, 404, { error: e.message });
      if (e instanceof ValidationError) return send(res, 400, { error: e.message });
      if (e instanceof Error && /UNIQUE|CHECK|FOREIGN KEY|constraint/i.test(e.message)) return send(res, 409, { error: "Conflicts with existing data" });
      console.error("[api] unexpected error:", e instanceof Error ? e.message : e);
      return send(res, 500, { error: "Internal error" }); // details stay in the server log, never in the response
    }
  }
  return handle;
}
