# Personal AI Job Assistant (local dashboard)

A local-first layer added on top of the existing job-search MCP server. Nothing here applies to jobs, sends email or sends messages.

## Architecture

| Piece | Where | Notes |
|---|---|---|
| Existing MCP server (unchanged tools) | `main.ts`, `server.ts`, `pipeline.ts`, `sourcing.ts`, `db.ts` (JSON store `data/jobs.json`) | Only `main.ts` changed: it additionally registers the `assistant_*` tools, failing soft if unavailable. |
| SQLite store + migrations | `app/schema.ts`, `app/store.ts` | `node:sqlite` (Node >= 22.5, no new DB dependency). File: `data/assistant.db` (git-ignored). Forward-only migrations; existing DB is copied to `*.bak-v<N>-<ts>` before any upgrade. |
| Discovery | `app/discovery.ts`, `app/normalize.ts` | Reuses the fetchers in `sourcing.ts` (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Remotive, RemoteOK). **No LinkedIn scraping.** |
| Matching | `app/matching.ts` | Deterministic, explainable, 6 weighted components (100 pts). No AI key needed. |
| CV workflow | `app/cv.ts` | DOCX in/out (`mammoth`, `docx`). Original stored write-once. Truthfulness guard blocks skills absent from the CV/profile. |
| Gmail (read-only) | `backend/gmail_sync.py`, `app/gmail.ts` | Metadata + snippet only, scope `gmail.readonly`. |
| HTTP API | `app/api.ts`, `app/server.ts` | `127.0.0.1:8787`, Host/Origin checks, upload size limit. |
| Dashboard | `dashboard/` | React + TypeScript + Vite. |
| MCP adapter | `app/mcp.ts` | `assistant_list_jobs`, `_job_details`, `_run_search`, `_track_job`, `_tracker`, `_recruiter_emails`, `_prepare_cv_draft`. |

## Run it

```bash
npm install
npm run dashboard:build   # once, and after UI changes
npm run app               # http://127.0.0.1:8787  (API + built dashboard)
# development with hot reload:
npm run app:dev           # API :8787 + Vite UI :5173
```

Tests / checks:

```bash
npm run test:app          # 21 tests: DB, API, CV, Gmail (mocked), matching, MCP regression
npm run typecheck && npm run typecheck:app && npm run build:server
```

## First-run checklist
1. **Search Settings** → review the defaults (from the brief), add your real skills, **Save**.
2. **CV and Documents** → upload your `.docx` CV (tick "test data" only for synthetic files).
3. **System Status** → *Import into SQLite* if an old `data/jobs.json` exists (non-destructive, repeatable, verifiable).
4. **Discover Jobs** → *Run job search*.
5. **Recruiter Emails** → *Sync from Gmail* (needs `backend/credentials.json` + `backend/token.json`; run `backend/gmail_test.py` once if the token is missing/expired).

## Data handling
- `data/`, `*.db`, `backend/credentials.json`, `backend/token.json`, `.venv/` are git-ignored. Stored email data is limited to sender, subject, date, a ≤200-char snippet and the Gmail message id.
- Seed data is flagged `is_seed` and removable via the Overview banner (`DELETE /api/seed`) without touching real rows.
- Salary: `advertised` only when the posting provides it; otherwise `unknown` (never estimated). Relative dates such as "4 hours ago" are not stored as dates.

## Known limitations
- Public ATS feeds carry few UAE Unity/game roles. Default extra boards (Bybit, Binance, Tamara, Careem, OKX, Crypto.com, Ziina, Thndr) were verified to list UAE jobs; add more slugs in Search Settings. Bayt, GulfTalent, Indeed and LinkedIn have no permitted open API here — use their links manually.
- The shared fetchers swallow network errors, so a source returning nothing is reported as "no matching postings (or unreachable)".
- PDF CV input is not implemented. `node:sqlite` needs Node ≥ 22.5 (MCP assistant tools silently skip on older Node).
- Changing the published package's `engines`/README was left to you (the working-tree `README.md` deletion pre-dates this work and was not touched).
