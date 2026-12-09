/**
 * SQLite schema + forward-only migrations for the Personal AI Job Assistant.
 *
 * Upgrade mechanism: each entry in MIGRATIONS runs once, in order, inside a transaction, and is
 * recorded in schema_migrations. Before applying any migration to an existing non-empty database
 * file, the file is copied to `<db>.bak-v<oldVersion>-<ts>` (see store.ts). Never edit a shipped
 * migration — append a new one.
 */

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const APPLICATION_STATUSES = [
  "discovered",
  "reviewed",
  "shortlisted",
  "preparing_application",
  "ready_to_apply",
  "applied_manually",
  "interview",
  "offer",
  "rejected",
  "archived",
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const STATUS_LABELS: Record<ApplicationStatus, string> = {
  discovered: "Discovered",
  reviewed: "Reviewed",
  shortlisted: "Shortlisted",
  preparing_application: "Preparing Application",
  ready_to_apply: "Ready to Apply",
  applied_manually: "Applied Manually",
  interview: "Interview",
  offer: "Offer",
  rejected: "Rejected",
  archived: "Archived",
};

const statusList = APPLICATION_STATUSES.map((s) => `'${s}'`).join(",");

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial schema",
    sql: `
CREATE TABLE profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  full_name TEXT,
  headline TEXT,
  location TEXT NOT NULL DEFAULT 'Dubai, UAE',
  years_experience REAL,
  skills_json TEXT NOT NULL DEFAULT '[]',
  primary_roles_json TEXT NOT NULL DEFAULT '[]',
  secondary_roles_json TEXT NOT NULL DEFAULT '[]',
  primary_keywords_json TEXT NOT NULL DEFAULT '[]',
  secondary_keywords_json TEXT NOT NULL DEFAULT '[]',
  salary_primary_min INTEGER,
  salary_secondary_min INTEGER,
  currency TEXT NOT NULL DEFAULT 'AED',
  prefer_uae INTEGER NOT NULL DEFAULT 1,
  accept_remote INTEGER NOT NULL DEFAULT 1,
  accept_relocation INTEGER NOT NULL DEFAULT 0,
  company_boards_json TEXT NOT NULL DEFAULT '{}',
  is_placeholder INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url_key TEXT UNIQUE,
  dedup_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  company TEXT NOT NULL,
  location TEXT,
  salary_text TEXT,
  salary_min INTEGER,
  salary_max INTEGER,
  salary_currency TEXT,
  salary_period TEXT,
  salary_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (salary_kind IN ('advertised','unknown')),
  description TEXT,
  source TEXT NOT NULL,
  source_url TEXT,
  apply_url TEXT,
  posted_at TEXT,
  discovered_at TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  employment_type TEXT,
  is_remote INTEGER,
  is_seed INTEGER NOT NULL DEFAULT 0,
  is_test_data INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_jobs_company ON jobs(company);
CREATE INDEX idx_jobs_discovered ON jobs(discovered_at);
CREATE INDEX idx_jobs_posted ON jobs(posted_at);

CREATE TABLE job_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  retrieved_at TEXT NOT NULL,
  UNIQUE (job_id, source, url)
);

CREATE TABLE saved_jobs (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  saved_at TEXT NOT NULL
);

CREATE TABLE match_scores (
  job_id INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  matcher TEXT NOT NULL,
  explanation_json TEXT NOT NULL,
  computed_at TEXT NOT NULL
);

CREATE TABLE applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN (${statusList})),
  notes TEXT,
  applied_at TEXT,
  interview_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_applications_status ON applications(status);

CREATE TABLE application_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL,
  note TEXT,
  changed_at TEXT NOT NULL
);
CREATE INDEX idx_history_app ON application_status_history(application_id);

CREATE TABLE cv_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  extracted_text TEXT NOT NULL,
  is_test_data INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE tailored_cvs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  base_cv_id INTEGER NOT NULL REFERENCES cv_documents(id),
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','final')),
  content_json TEXT NOT NULL,
  docx_path TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finalized_at TEXT,
  UNIQUE (job_id, version)
);

CREATE TABLE recruiter_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  email TEXT NOT NULL UNIQUE,
  company TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE email_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gmail_message_id TEXT NOT NULL UNIQUE,
  gmail_thread_id TEXT,
  from_addr TEXT,
  subject TEXT,
  snippet TEXT,
  received_at TEXT,
  category TEXT NOT NULL,
  summary TEXT,
  contact_id INTEGER REFERENCES recruiter_contacts(id),
  application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  needs_review INTEGER NOT NULL DEFAULT 1,
  fetched_at TEXT NOT NULL
);
CREATE INDEX idx_email_received ON email_refs(received_at);

CREATE TABLE draft_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER REFERENCES applications(id) ON DELETE CASCADE,
  contact_id INTEGER REFERENCES recruiter_contacts(id),
  subject TEXT,
  body TEXT NOT NULL,
  is_draft INTEGER NOT NULL DEFAULT 1 CHECK (is_draft = 1),
  created_at TEXT NOT NULL
);

CREATE TABLE search_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  criteria_json TEXT NOT NULL,
  sources_json TEXT NOT NULL DEFAULT '[]',
  fetched_count INTEGER NOT NULL DEFAULT 0,
  new_count INTEGER NOT NULL DEFAULT 0,
  duplicate_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE source_errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER REFERENCES search_runs(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  message TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);

CREATE TABLE legacy_imports (
  job_key TEXT PRIMARY KEY,
  job_id INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  origin TEXT NOT NULL,
  imported_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: "job contacts and outreach",
    sql: `
CREATE TABLE job_contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email','phone','url')),
  value TEXT NOT NULL,
  note TEXT,
  origin TEXT NOT NULL DEFAULT 'posting',
  found_at TEXT NOT NULL,
  UNIQUE (job_id, kind, value)
);
CREATE TABLE outreach (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('email','linkedin','whatsapp','other')),
  target TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','contacted','replied','closed')),
  contacted_at TEXT,
  follow_up_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_outreach_job ON outreach(job_id);
`,
  },
];

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;
