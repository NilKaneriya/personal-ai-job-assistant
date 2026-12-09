/**
 * SQLite access layer (node:sqlite). All SQL is parameterized. One Store instance per database file.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { normalizeJobUrl } from "../utils.js";
import { APPLICATION_STATUSES, LATEST_VERSION, MIGRATIONS, type ApplicationStatus } from "./schema.js";

export const APP_ROOT = path.resolve(import.meta.dirname, "..");
export const DEFAULT_DB_PATH = process.env.JOB_ASSISTANT_DB
  ? path.resolve(process.env.JOB_ASSISTANT_DB)
  : path.join(APP_ROOT, "data", "assistant.db");

const now = () => new Date().toISOString();
const json = (v: unknown) => JSON.stringify(v);
type Row = Record<string, any>;

// ---------- shared types ----------
export interface Profile {
  fullName: string | null;
  headline: string | null;
  location: string;
  yearsExperience: number | null;
  skills: string[];
  primaryRoles: string[];
  secondaryRoles: string[];
  primaryKeywords: string[];
  secondaryKeywords: string[];
  salaryPrimaryMin: number | null;
  salarySecondaryMin: number | null;
  currency: string;
  preferUae: boolean;
  acceptRemote: boolean;
  acceptRelocation: boolean;
  /** Extra company career boards to query, e.g. { greenhouse: ["slug"], lever: [], ashby: [] } */
  companyBoards: { greenhouse: string[]; lever: string[]; ashby: string[] };
  isPlaceholder: boolean;
  updatedAt: string;
}

export interface NewJob {
  title: string;
  company: string;
  location?: string | null;
  salaryText?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  salaryCurrency?: string | null;
  salaryPeriod?: string | null;
  description?: string | null;
  source: string;
  sourceUrl?: string | null;
  applyUrl?: string | null;
  postedAt?: string | null;
  employmentType?: string | null;
  isRemote?: boolean | null;
  isSeed?: boolean;
  isTestData?: boolean;
}

export interface JobRecord {
  id: number;
  title: string;
  company: string;
  location: string | null;
  salaryText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  salaryKind: "advertised" | "unknown";
  description: string | null;
  source: string;
  sourceUrl: string | null;
  applyUrl: string | null;
  postedAt: string | null;
  discoveredAt: string;
  retrievedAt: string;
  employmentType: string | null;
  isRemote: boolean | null;
  isSeed: boolean;
  isTestData: boolean;
  saved: boolean;
  score: number | null;
  applicationStatus: ApplicationStatus | null;
}

export interface JobFilters {
  q?: string;
  roles?: string[];
  location?: string;
  minSalary?: number;
  currency?: string;
  salaryKnownOnly?: boolean;
  postedWithinDays?: number;
  source?: string;
  savedOnly?: boolean;
  minScore?: number;
  includeSeed?: boolean;
  sort?: "score" | "recent" | "salary" | "company";
  limit?: number;
  offset?: number;
}

// ---------- key normalization ----------
const LEGAL_SUFFIX = /\b(inc|llc|ltd|limited|fz[- ]?llc|fzco|fze|pjsc|gmbh|corp|corporation|co|plc|llp)\b\.?/g;
export const normCompany = (s: string) =>
  s.toLowerCase().replace(LEGAL_SUFFIX, "").replace(/[^a-z0-9]+/g, " ").trim();
export const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]+/g, " ").trim();
export const normCity = (s?: string | null) => {
  const first = (s ?? "").toLowerCase().split(/[,;/(|–-]/)[0] ?? "";
  return first.replace(/[^a-z0-9 ]+/g, "").trim();
};
export function dedupKey(j: Pick<NewJob, "title" | "company" | "location">): string {
  return `${normCompany(j.company)}|${normTitle(j.title)}|${normCity(j.location)}`;
}

export class Store {
  readonly db: DatabaseSync;
  readonly path: string;

  constructor(dbPath: string = DEFAULT_DB_PATH) {
    this.path = dbPath;
    if (dbPath !== ":memory:") fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  close() {
    this.db.close();
  }

  // ---------- migrations ----------
  schemaVersion(): number {
    const t = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
    if (!t) return 0;
    const r = this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as Row;
    return (r.v as number) ?? 0;
  }

  private migrate() {
    const current = this.schemaVersion();
    if (current >= LATEST_VERSION) return;
    if (current > 0 && this.path !== ":memory:") {
      const stamp = now().replace(/[:.]/g, "-");
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      fs.copyFileSync(this.path, `${this.path}.bak-v${current}-${stamp}`);
    }
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    for (const m of MIGRATIONS.filter((x) => x.version > current)) {
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?,?,?)").run(m.version, m.name, now());
      });
    }
  }

  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn(); // reentrant: join the outer transaction
    this.db.exec("BEGIN");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private get(sql: string, ...p: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...p) as Row | undefined;
  }
  private all(sql: string, ...p: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...p) as Row[];
  }
  private run(sql: string, ...p: SQLInputValue[]) {
    return this.db.prepare(sql).run(...p);
  }

  // ---------- profile ----------
  getProfile(): Profile | null {
    const r = this.get("SELECT * FROM profile WHERE id = 1");
    if (!r) return null;
    const boards = JSON.parse(r.company_boards_json || "{}");
    return {
      fullName: r.full_name,
      headline: r.headline,
      location: r.location,
      yearsExperience: r.years_experience,
      skills: JSON.parse(r.skills_json),
      primaryRoles: JSON.parse(r.primary_roles_json),
      secondaryRoles: JSON.parse(r.secondary_roles_json),
      primaryKeywords: JSON.parse(r.primary_keywords_json),
      secondaryKeywords: JSON.parse(r.secondary_keywords_json),
      salaryPrimaryMin: r.salary_primary_min,
      salarySecondaryMin: r.salary_secondary_min,
      currency: r.currency,
      preferUae: !!r.prefer_uae,
      acceptRemote: !!r.accept_remote,
      acceptRelocation: !!r.accept_relocation,
      companyBoards: { greenhouse: boards.greenhouse ?? [], lever: boards.lever ?? [], ashby: boards.ashby ?? [] },
      isPlaceholder: !!r.is_placeholder,
      updatedAt: r.updated_at,
    };
  }

  saveProfile(p: Omit<Profile, "updatedAt">): Profile {
    this.run(
      `INSERT INTO profile (id, full_name, headline, location, years_experience, skills_json, primary_roles_json,
         secondary_roles_json, primary_keywords_json, secondary_keywords_json, salary_primary_min, salary_secondary_min,
         currency, prefer_uae, accept_remote, accept_relocation, company_boards_json, is_placeholder, updated_at)
       VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name, headline=excluded.headline, location=excluded.location,
         years_experience=excluded.years_experience, skills_json=excluded.skills_json,
         primary_roles_json=excluded.primary_roles_json, secondary_roles_json=excluded.secondary_roles_json,
         primary_keywords_json=excluded.primary_keywords_json, secondary_keywords_json=excluded.secondary_keywords_json,
         salary_primary_min=excluded.salary_primary_min, salary_secondary_min=excluded.salary_secondary_min,
         currency=excluded.currency, prefer_uae=excluded.prefer_uae, accept_remote=excluded.accept_remote,
         accept_relocation=excluded.accept_relocation, company_boards_json=excluded.company_boards_json,
         is_placeholder=excluded.is_placeholder, updated_at=excluded.updated_at`,
      p.fullName,
      p.headline,
      p.location,
      p.yearsExperience,
      json(p.skills),
      json(p.primaryRoles),
      json(p.secondaryRoles),
      json(p.primaryKeywords),
      json(p.secondaryKeywords),
      p.salaryPrimaryMin,
      p.salarySecondaryMin,
      p.currency,
      p.preferUae ? 1 : 0,
      p.acceptRemote ? 1 : 0,
      p.acceptRelocation ? 1 : 0,
      json(p.companyBoards),
      p.isPlaceholder ? 1 : 0,
      now(),
    );
    return this.getProfile()!;
  }

  // ---------- jobs ----------
  /** Insert a job, or merge into an existing one (same URL or same company+title+city). */
  upsertJob(j: NewJob): { id: number; created: boolean } {
    const urlSrc = j.applyUrl || j.sourceUrl;
    const urlKey = urlSrc ? normalizeJobUrl(urlSrc) : null;
    const dKey = dedupKey(j);
    const t = now();
    const existing =
      (urlKey ? this.get("SELECT id FROM jobs WHERE url_key = ?", urlKey) : undefined) ??
      this.get("SELECT id FROM jobs WHERE dedup_key = ?", dKey);
    if (existing) {
      const id = existing.id as number;
      // Refresh retrieval time and fill fields that were previously missing; never overwrite known values.
      this.run(
        `UPDATE jobs SET retrieved_at = ?,
           description = COALESCE(NULLIF(description,''), ?),
           posted_at = COALESCE(posted_at, ?),
           apply_url = COALESCE(apply_url, ?),
           location = COALESCE(location, ?)
         WHERE id = ?`,
        t,
        j.description ?? null,
        j.postedAt ?? null,
        j.applyUrl ?? null,
        j.location ?? null,
        id,
      );
      this.addSourceRef(id, j.source, urlSrc, t);
      return { id, created: false };
    }
    const advertised = !!(j.salaryText || j.salaryMin || j.salaryMax);
    const r = this.run(
      `INSERT INTO jobs (url_key, dedup_key, title, company, location, salary_text, salary_min, salary_max, salary_currency,
         salary_period, salary_kind, description, source, source_url, apply_url, posted_at, discovered_at, retrieved_at,
         employment_type, is_remote, is_seed, is_test_data)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      urlKey,
      dKey,
      j.title.trim(),
      j.company.trim(),
      j.location ?? null,
      j.salaryText ?? null,
      j.salaryMin ?? null,
      j.salaryMax ?? null,
      j.salaryCurrency ?? null,
      j.salaryPeriod ?? null,
      advertised ? "advertised" : "unknown",
      j.description ?? null,
      j.source,
      j.sourceUrl ?? urlSrc ?? null,
      j.applyUrl ?? null,
      j.postedAt ?? null,
      t,
      t,
      j.employmentType ?? null,
      j.isRemote == null ? null : j.isRemote ? 1 : 0,
      j.isSeed ? 1 : 0,
      j.isTestData ? 1 : 0,
    );
    const id = Number(r.lastInsertRowid);
    this.addSourceRef(id, j.source, urlSrc, t);
    return { id, created: true };
  }

  private addSourceRef(jobId: number, source: string, url: string | null | undefined, t: string) {
    if (!url) return;
    this.run("INSERT OR IGNORE INTO job_sources (job_id, source, url, retrieved_at) VALUES (?,?,?,?)", jobId, source, url, t);
  }

  private mapJob(r: Row): JobRecord {
    return {
      id: r.id,
      title: r.title,
      company: r.company,
      location: r.location,
      salaryText: r.salary_text,
      salaryMin: r.salary_min,
      salaryMax: r.salary_max,
      salaryCurrency: r.salary_currency,
      salaryPeriod: r.salary_period,
      salaryKind: r.salary_kind,
      description: r.description,
      source: r.source,
      sourceUrl: r.source_url,
      applyUrl: r.apply_url,
      postedAt: r.posted_at,
      discoveredAt: r.discovered_at,
      retrievedAt: r.retrieved_at,
      employmentType: r.employment_type,
      isRemote: r.is_remote == null ? null : !!r.is_remote,
      isSeed: !!r.is_seed,
      isTestData: !!r.is_test_data,
      saved: !!r.saved,
      score: r.score ?? null,
      applicationStatus: r.app_status ?? null,
    };
  }

  private static readonly JOB_SELECT = `
    SELECT j.*, (s.job_id IS NOT NULL) AS saved, m.score AS score, a.status AS app_status
    FROM jobs j
    LEFT JOIN saved_jobs s ON s.job_id = j.id
    LEFT JOIN match_scores m ON m.job_id = j.id
    LEFT JOIN applications a ON a.job_id = j.id`;

  getJob(id: number): JobRecord | null {
    const r = this.get(`${Store.JOB_SELECT} WHERE j.id = ?`, id);
    return r ? this.mapJob(r) : null;
  }

  getJobSources(id: number): { source: string; url: string; retrievedAt: string }[] {
    return this.all("SELECT source, url, retrieved_at FROM job_sources WHERE job_id = ? ORDER BY id", id).map((r) => ({
      source: r.source,
      url: r.url,
      retrievedAt: r.retrieved_at,
    }));
  }

  listJobs(f: JobFilters = {}): { total: number; jobs: JobRecord[] } {
    const where: string[] = [];
    const p: SQLInputValue[] = [];
    if (!f.includeSeed && f.includeSeed !== undefined) where.push("j.is_seed = 0");
    if (f.q) {
      where.push("(j.title LIKE ? ESCAPE '\\' OR j.company LIKE ? ESCAPE '\\' OR j.description LIKE ? ESCAPE '\\')");
      const like = `%${f.q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;
      p.push(like, like, like);
    }
    if (f.roles?.length) {
      where.push("(" + f.roles.map(() => "j.title LIKE ? ESCAPE '\\'").join(" OR ") + ")");
      for (const r of f.roles) p.push(`%${r.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    }
    if (f.location) {
      where.push("j.location LIKE ? ESCAPE '\\'");
      p.push(`%${f.location.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    }
    if (f.salaryKnownOnly) where.push("j.salary_kind = 'advertised'");
    if (f.minSalary) {
      // Only advertised salaries can satisfy a salary filter; unknown salaries are excluded, not guessed.
      // Figures are stored as monthly amounts, so only same-currency salaries are comparable.
      where.push("(COALESCE(j.salary_max, j.salary_min) >= ? AND j.salary_currency = ?)");
      p.push(f.minSalary, f.currency ?? "AED");
    }
    if (f.postedWithinDays) {
      where.push("COALESCE(j.posted_at, j.discovered_at) >= ?");
      p.push(new Date(Date.now() - f.postedWithinDays * 864e5).toISOString());
    }
    if (f.source) {
      where.push("j.source = ?");
      p.push(f.source);
    }
    if (f.savedOnly) where.push("s.job_id IS NOT NULL");
    if (f.minScore != null) {
      where.push("m.score >= ?");
      p.push(f.minScore);
    }
    const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
    const order =
      f.sort === "recent"
        ? "COALESCE(j.posted_at, j.discovered_at) DESC"
        : f.sort === "salary"
          ? "COALESCE(j.salary_max, j.salary_min) DESC NULLS LAST"
          : f.sort === "company"
            ? "j.company COLLATE NOCASE ASC"
            : "m.score DESC NULLS LAST, j.discovered_at DESC";
    const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
    const offset = Math.max(f.offset ?? 0, 0);
    const total = (this.get(`SELECT COUNT(*) AS n FROM jobs j LEFT JOIN saved_jobs s ON s.job_id=j.id LEFT JOIN match_scores m ON m.job_id=j.id${w}`, ...p) as Row).n as number;
    const rows = this.all(`${Store.JOB_SELECT}${w} ORDER BY ${order}, j.id DESC LIMIT ? OFFSET ?`, ...p, limit, offset);
    return { total, jobs: rows.map((r) => this.mapJob(r)) };
  }

  setSaved(jobId: number, saved: boolean) {
    if (!this.get("SELECT 1 FROM jobs WHERE id = ?", jobId)) throw new NotFoundError("job");
    if (saved) this.run("INSERT OR IGNORE INTO saved_jobs (job_id, saved_at) VALUES (?,?)", jobId, now());
    else this.run("DELETE FROM saved_jobs WHERE job_id = ?", jobId);
  }

  /** Remove only seed/demo rows (never touches real jobs or user-entered data on them). */
  deleteSeedData(): number {
    return Number(this.run("DELETE FROM jobs WHERE is_seed = 1").changes);
  }

  // ---------- matches ----------
  saveMatch(jobId: number, score: number, matcher: string, explanation: unknown) {
    this.run(
      `INSERT INTO match_scores (job_id, score, matcher, explanation_json, computed_at) VALUES (?,?,?,?,?)
       ON CONFLICT(job_id) DO UPDATE SET score=excluded.score, matcher=excluded.matcher,
         explanation_json=excluded.explanation_json, computed_at=excluded.computed_at`,
      jobId,
      Math.max(0, Math.min(100, Math.round(score))),
      matcher,
      json(explanation),
      now(),
    );
  }

  getMatch(jobId: number): { score: number; matcher: string; explanation: any; computedAt: string } | null {
    const r = this.get("SELECT * FROM match_scores WHERE job_id = ?", jobId);
    return r ? { score: r.score, matcher: r.matcher, explanation: JSON.parse(r.explanation_json), computedAt: r.computed_at } : null;
  }

  // ---------- applications ----------
  /** Create the application row for a job (idempotent). */
  trackJob(jobId: number, status: ApplicationStatus = "discovered", note?: string): { id: number; created: boolean } {
    if (!this.get("SELECT 1 FROM jobs WHERE id = ?", jobId)) throw new NotFoundError("job");
    const existing = this.get("SELECT id FROM applications WHERE job_id = ?", jobId);
    if (existing) return { id: existing.id, created: false };
    return this.tx(() => {
      const t = now();
      const r = this.run(
        "INSERT INTO applications (job_id, status, created_at, updated_at) VALUES (?,?,?,?)",
        jobId,
        status,
        t,
        t,
      );
      const id = Number(r.lastInsertRowid);
      this.run(
        "INSERT INTO application_status_history (application_id, from_status, to_status, note, changed_at) VALUES (?,?,?,?,?)",
        id,
        null,
        status,
        note ?? "Added to tracker",
        t,
      );
      return { id, created: true };
    });
  }

  updateApplication(
    id: number,
    patch: { status?: ApplicationStatus; notes?: string | null; appliedAt?: string | null; interviewAt?: string | null; note?: string },
  ) {
    const cur = this.get("SELECT * FROM applications WHERE id = ?", id);
    if (!cur) throw new NotFoundError("application");
    if (patch.status && !APPLICATION_STATUSES.includes(patch.status)) throw new ValidationError("invalid status");
    this.tx(() => {
      const t = now();
      const status = patch.status ?? (cur.status as ApplicationStatus);
      let appliedAt = patch.appliedAt !== undefined ? patch.appliedAt : (cur.applied_at as string | null);
      if (patch.status === "applied_manually" && !appliedAt) appliedAt = t; // record the date of the manual application
      this.run(
        "UPDATE applications SET status=?, notes=?, applied_at=?, interview_at=?, updated_at=? WHERE id=?",
        status,
        patch.notes !== undefined ? patch.notes : cur.notes,
        appliedAt,
        patch.interviewAt !== undefined ? patch.interviewAt : cur.interview_at,
        t,
        id,
      );
      if (patch.status && patch.status !== cur.status) {
        this.run(
          "INSERT INTO application_status_history (application_id, from_status, to_status, note, changed_at) VALUES (?,?,?,?,?)",
          id,
          cur.status,
          patch.status,
          patch.note ?? null,
          t,
        );
      }
    });
  }

  listApplications() {
    return this.all(
      `SELECT a.*, j.title, j.company, j.location, j.apply_url, j.source_url, m.score
       FROM applications a JOIN jobs j ON j.id = a.job_id LEFT JOIN match_scores m ON m.job_id = j.id
       ORDER BY a.updated_at DESC`,
    ).map((r) => ({
      id: r.id as number,
      jobId: r.job_id as number,
      status: r.status as ApplicationStatus,
      notes: r.notes as string | null,
      appliedAt: r.applied_at as string | null,
      interviewAt: r.interview_at as string | null,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      title: r.title as string,
      company: r.company as string,
      location: r.location as string | null,
      url: (r.apply_url ?? r.source_url) as string | null,
      score: (r.score ?? null) as number | null,
    }));
  }

  getApplicationHistory(id: number) {
    return this.all("SELECT from_status, to_status, note, changed_at FROM application_status_history WHERE application_id = ? ORDER BY id", id).map(
      (r) => ({ from: r.from_status as string | null, to: r.to_status as string, note: r.note as string | null, changedAt: r.changed_at as string }),
    );
  }

  // ---------- CV ----------
  addCv(d: { filename: string; storedPath: string; sha256: string; text: string; isTestData?: boolean }) {
    const dup = this.get("SELECT id FROM cv_documents WHERE sha256 = ?", d.sha256);
    if (dup) return { id: dup.id as number, created: false };
    const r = this.run(
      "INSERT INTO cv_documents (filename, stored_path, sha256, extracted_text, is_test_data, created_at) VALUES (?,?,?,?,?,?)",
      d.filename,
      d.storedPath,
      d.sha256,
      d.text,
      d.isTestData ? 1 : 0,
      now(),
    );
    return { id: Number(r.lastInsertRowid), created: true };
  }

  listCvs() {
    return this.all("SELECT id, filename, sha256, is_test_data, created_at, length(extracted_text) AS chars FROM cv_documents ORDER BY id DESC").map((r) => ({
      id: r.id as number,
      filename: r.filename as string,
      isTestData: !!r.is_test_data,
      createdAt: r.created_at as string,
      chars: r.chars as number,
    }));
  }

  getCv(id: number) {
    const r = this.get("SELECT * FROM cv_documents WHERE id = ?", id);
    return r
      ? { id: r.id as number, filename: r.filename as string, storedPath: r.stored_path as string, text: r.extracted_text as string, isTestData: !!r.is_test_data, createdAt: r.created_at as string }
      : null;
  }

  createTailoredCv(jobId: number, baseCvId: number, content: unknown) {
    return this.tx(() => {
      const v = ((this.get("SELECT MAX(version) AS v FROM tailored_cvs WHERE job_id = ?", jobId)?.v as number | null) ?? 0) + 1;
      const t = now();
      const r = this.run(
        "INSERT INTO tailored_cvs (job_id, base_cv_id, version, status, content_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
        jobId,
        baseCvId,
        v,
        "draft",
        json(content),
        t,
        t,
      );
      return { id: Number(r.lastInsertRowid), version: v };
    });
  }

  private mapTailored(r: Row) {
    return {
      id: r.id as number,
      jobId: r.job_id as number,
      baseCvId: r.base_cv_id as number,
      version: r.version as number,
      status: r.status as "draft" | "final",
      content: JSON.parse(r.content_json),
      docxPath: r.docx_path as string | null,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      finalizedAt: r.finalized_at as string | null,
    };
  }

  getTailoredCv(id: number) {
    const r = this.get("SELECT * FROM tailored_cvs WHERE id = ?", id);
    return r ? this.mapTailored(r) : null;
  }

  listTailoredCvs(jobId?: number) {
    const rows = jobId
      ? this.all("SELECT * FROM tailored_cvs WHERE job_id = ? ORDER BY version DESC", jobId)
      : this.all("SELECT t.*, j.title AS job_title, j.company AS job_company FROM tailored_cvs t JOIN jobs j ON j.id = t.job_id ORDER BY t.id DESC");
    return rows.map((r) => ({ ...this.mapTailored(r), jobTitle: r.job_title as string | undefined, jobCompany: r.job_company as string | undefined }));
  }

  updateTailoredCv(id: number, patch: { content?: unknown; docxPath?: string | null; status?: "draft" | "final" }) {
    const cur = this.get("SELECT * FROM tailored_cvs WHERE id = ?", id);
    if (!cur) throw new NotFoundError("tailored cv");
    if (cur.status === "final" && patch.content !== undefined) throw new ValidationError("a finalized CV cannot be edited; create a new version");
    const t = now();
    this.run(
      "UPDATE tailored_cvs SET content_json=?, docx_path=?, status=?, updated_at=?, finalized_at=? WHERE id=?",
      patch.content !== undefined ? json(patch.content) : cur.content_json,
      patch.docxPath !== undefined ? patch.docxPath : cur.docx_path,
      patch.status ?? cur.status,
      t,
      patch.status === "final" ? t : cur.finalized_at,
      id,
    );
  }

  // ---------- email ----------
  upsertContact(email: string, name?: string | null, company?: string | null): number {
    const e = email.trim().toLowerCase();
    const ex = this.get("SELECT id FROM recruiter_contacts WHERE email = ?", e);
    if (ex) return ex.id as number;
    return Number(this.run("INSERT INTO recruiter_contacts (name, email, company, created_at) VALUES (?,?,?,?)", name ?? null, e, company ?? null, now()).lastInsertRowid);
  }

  upsertEmailRef(d: {
    gmailMessageId: string;
    threadId?: string | null;
    from?: string | null;
    subject?: string | null;
    snippet?: string | null;
    receivedAt?: string | null;
    category: string;
    summary?: string | null;
    contactId?: number | null;
    applicationId?: number | null;
  }): { id: number; created: boolean } {
    const ex = this.get("SELECT id FROM email_refs WHERE gmail_message_id = ?", d.gmailMessageId);
    if (ex) return { id: ex.id as number, created: false };
    const r = this.run(
      `INSERT INTO email_refs (gmail_message_id, gmail_thread_id, from_addr, subject, snippet, received_at, category, summary,
         contact_id, application_id, needs_review, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,1,?)`,
      d.gmailMessageId,
      d.threadId ?? null,
      d.from ?? null,
      d.subject ?? null,
      d.snippet ?? null,
      d.receivedAt ?? null,
      d.category,
      d.summary ?? null,
      d.contactId ?? null,
      d.applicationId ?? null,
      now(),
    );
    return { id: Number(r.lastInsertRowid), created: true };
  }

  listEmails(opts: { needsReviewOnly?: boolean } = {}) {
    const rows = this.all(
      `SELECT e.*, c.name AS contact_name, c.email AS contact_email, j.title AS job_title, j.company AS job_company
       FROM email_refs e LEFT JOIN recruiter_contacts c ON c.id = e.contact_id
       LEFT JOIN applications a ON a.id = e.application_id LEFT JOIN jobs j ON j.id = a.job_id
       ${opts.needsReviewOnly ? "WHERE e.needs_review = 1" : ""} ORDER BY e.received_at DESC LIMIT 200`,
    );
    return rows.map((r) => ({
      id: r.id as number,
      gmailMessageId: r.gmail_message_id as string,
      // Gmail deep link: opens the original message in the user's own mailbox.
      gmailUrl: `https://mail.google.com/mail/u/0/#all/${r.gmail_message_id}`,
      from: r.from_addr as string | null,
      subject: r.subject as string | null,
      snippet: r.snippet as string | null,
      receivedAt: r.received_at as string | null,
      category: r.category as string,
      summary: r.summary as string | null,
      contactName: r.contact_name as string | null,
      applicationId: r.application_id as number | null,
      jobTitle: r.job_title as string | null,
      jobCompany: r.job_company as string | null,
      needsReview: !!r.needs_review,
    }));
  }

  markEmailReviewed(id: number, reviewed: boolean) {
    if (!Number(this.run("UPDATE email_refs SET needs_review = ? WHERE id = ?", reviewed ? 0 : 1, id).changes)) throw new NotFoundError("email");
  }

  addDraftMessage(d: { applicationId?: number | null; contactId?: number | null; subject?: string; body: string }) {
    return Number(
      this.run("INSERT INTO draft_messages (application_id, contact_id, subject, body, is_draft, created_at) VALUES (?,?,?,?,1,?)", d.applicationId ?? null, d.contactId ?? null, d.subject ?? null, d.body, now())
        .lastInsertRowid,
    );
  }


  // ---------- job contacts & outreach ----------
  addJobContact(jobId: number, kind: "email" | "phone" | "url", value: string, note?: string) {
    this.run("INSERT OR IGNORE INTO job_contacts (job_id, kind, value, note, origin, found_at) VALUES (?,?,?,?,'posting',?)", jobId, kind, value, note ?? null, now());
  }
  listJobContacts(jobId: number) {
    return this.all("SELECT kind, value, note, found_at FROM job_contacts WHERE job_id = ? ORDER BY id", jobId).map((r) => ({
      kind: r.kind as "email" | "phone" | "url",
      value: r.value as string,
      note: r.note as string | null,
      foundAt: r.found_at as string,
    }));
  }
  addOutreach(d: { jobId: number; channel: string; target?: string | null; subject?: string | null; body: string }) {
    if (!this.get("SELECT 1 FROM jobs WHERE id = ?", d.jobId)) throw new NotFoundError("job");
    const t = now();
    return Number(
      this.run(
        "INSERT INTO outreach (job_id, channel, target, subject, body, status, created_at, updated_at) VALUES (?,?,?,?,?,'draft',?,?)",
        d.jobId, d.channel, d.target ?? null, d.subject ?? null, d.body, t, t,
      ).lastInsertRowid,
    );
  }
  updateOutreach(id: number, p: { body?: string; subject?: string | null; target?: string | null; status?: "draft" | "contacted" | "replied" | "closed"; followUpDays?: number | null }) {
    const cur = this.get("SELECT * FROM outreach WHERE id = ?", id);
    if (!cur) throw new NotFoundError("outreach");
    const t = now();
    const contactedAt = p.status === "contacted" && !cur.contacted_at ? t : cur.contacted_at;
    let followUp = cur.follow_up_at as string | null;
    if (p.followUpDays !== undefined) followUp = p.followUpDays ? new Date(Date.now() + p.followUpDays * 864e5).toISOString() : null;
    else if (p.status === "contacted" && !followUp) followUp = new Date(Date.now() + 7 * 864e5).toISOString();
    if (p.status === "replied" || p.status === "closed") followUp = null;
    this.run(
      "UPDATE outreach SET body=?, subject=?, target=?, status=?, contacted_at=?, follow_up_at=?, updated_at=? WHERE id=?",
      p.body ?? cur.body, p.subject !== undefined ? p.subject : cur.subject, p.target !== undefined ? p.target : cur.target,
      p.status ?? cur.status, contactedAt, followUp, t, id,
    );
  }
  listOutreach(jobId?: number) {
    const rows = this.all(
      `SELECT o.*, j.title, j.company FROM outreach o JOIN jobs j ON j.id = o.job_id ${jobId ? "WHERE o.job_id = ?" : ""} ORDER BY o.updated_at DESC`,
      ...(jobId ? [jobId] : []),
    );
    const nowIso = now();
    return rows.map((r) => ({
      id: r.id as number,
      jobId: r.job_id as number,
      title: r.title as string,
      company: r.company as string,
      channel: r.channel as string,
      target: r.target as string | null,
      subject: r.subject as string | null,
      body: r.body as string,
      status: r.status as "draft" | "contacted" | "replied" | "closed",
      contactedAt: r.contacted_at as string | null,
      followUpAt: r.follow_up_at as string | null,
      followUpDue: !!r.follow_up_at && (r.follow_up_at as string) <= nowIso && r.status === "contacted",
      updatedAt: r.updated_at as string,
    }));
  }

  // ---------- search runs ----------
  startRun(criteria: unknown, sources: string[]): number {
    return Number(this.run("INSERT INTO search_runs (started_at, criteria_json, sources_json) VALUES (?,?,?)", now(), json(criteria), json(sources)).lastInsertRowid);
  }
  finishRun(id: number, fetched: number, created: number, duplicates: number) {
    this.run("UPDATE search_runs SET finished_at=?, fetched_count=?, new_count=?, duplicate_count=? WHERE id=?", now(), fetched, created, duplicates, id);
  }
  addSourceError(runId: number | null, source: string, message: string) {
    this.run("INSERT INTO source_errors (run_id, source, message, occurred_at) VALUES (?,?,?,?)", runId, source, message.slice(0, 500), now());
  }
  listRuns(limit = 20) {
    return this.all("SELECT * FROM search_runs ORDER BY id DESC LIMIT ?", limit).map((r) => ({
      id: r.id as number,
      startedAt: r.started_at as string,
      finishedAt: r.finished_at as string | null,
      sources: JSON.parse(r.sources_json) as string[],
      fetched: r.fetched_count as number,
      created: r.new_count as number,
      duplicates: r.duplicate_count as number,
      errors: this.all("SELECT source, message, occurred_at FROM source_errors WHERE run_id = ?", r.id).map((e) => ({ source: e.source as string, message: e.message as string, at: e.occurred_at as string })),
    }));
  }

  // ---------- legacy import ledger ----------
  legacyImported(key: string): boolean {
    return !!this.get("SELECT 1 FROM legacy_imports WHERE job_key = ?", key);
  }
  recordLegacy(key: string, jobId: number, origin: string) {
    this.run("INSERT OR IGNORE INTO legacy_imports (job_key, job_id, origin, imported_at) VALUES (?,?,?,?)", key, jobId, origin, now());
  }

  // ---------- overview ----------
  overview() {
    const n = (sql: string, ...p: SQLInputValue[]) => (this.get(sql, ...p)?.n as number) ?? 0;
    const week = new Date(Date.now() - 7 * 864e5).toISOString();
    const byStatus = Object.fromEntries(this.all("SELECT status, COUNT(*) AS n FROM applications GROUP BY status").map((r) => [r.status as string, r.n as number]));
    return {
      totalJobs: n("SELECT COUNT(*) AS n FROM jobs WHERE is_seed = 0"),
      newJobsThisWeek: n("SELECT COUNT(*) AS n FROM jobs WHERE is_seed = 0 AND discovered_at >= ?", week),
      savedJobs: n("SELECT COUNT(*) AS n FROM saved_jobs"),
      shortlisted: byStatus["shortlisted"] ?? 0,
      applicationsTracked: n("SELECT COUNT(*) AS n FROM applications"),
      byStatus,
      upcomingInterviews: this.all(
        `SELECT a.id, a.interview_at, j.title, j.company FROM applications a JOIN jobs j ON j.id=a.job_id
         WHERE a.interview_at IS NOT NULL AND a.interview_at >= ? ORDER BY a.interview_at LIMIT 10`,
        now(),
      ).map((r) => ({ applicationId: r.id as number, at: r.interview_at as string, title: r.title as string, company: r.company as string })),
      emailsNeedingReview: n("SELECT COUNT(*) AS n FROM email_refs WHERE needs_review = 1"),
      seedJobs: n("SELECT COUNT(*) AS n FROM jobs WHERE is_seed = 1"),
      cvCount: n("SELECT COUNT(*) AS n FROM cv_documents"),
      draftCvs: n("SELECT COUNT(*) AS n FROM tailored_cvs WHERE status = 'draft'"),
    };
  }
}

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
  }
}
export class ValidationError extends Error {}
