# Personal AI Job Assistant

A local-first, private job-search assistant: discover relevant jobs (UAE focus), score them against your profile with an explainable heuristic, track applications, prepare tailored CV drafts, and monitor recruiter emails — all stored in a local SQLite database.

Built on top of the open-source [job-search-mcp](https://github.com/Servation/job-search-mcp) MCP server (MIT, see `LICENSE`). The original MCP tools are preserved and still work with Claude Desktop.

> **Safety rules built into the app:** it never submits applications, never sends emails or messages, and Gmail access is read-only (`gmail.readonly`). You review and submit everything yourself.

## Features
- **Job discovery** from permitted public feeds (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Remotive, RemoteOK). No LinkedIn scraping, no paid APIs.
- **Honest data:** salary is shown only when advertised (never estimated); missing fields are labelled; duplicates are merged with source attribution.
- **Explainable matching:** 6 weighted components, matched / missing / uncertain skills. No AI key required.
- **Application tracker** with editable statuses and history.
- **CV workflow:** upload DOCX → tailored draft → edit → DOCX download. Original is never modified; a guard blocks skills that are not in your CV/profile.
- **Recruiter emails:** read-only Gmail metadata + snippets, matched to tracked applications, with a link to the original.
- **React dashboard** (Overview, Discover, Saved, Job Details, Tracker, CV, Emails, Settings, Status).
- **MCP tools** (`assistant_*`) so Claude can query the same database.

## Quick start
Requires Node ≥ 22.5 (uses `node:sqlite`).

```bash
npm install
npm run dashboard:build
npm run app            # http://127.0.0.1:8787
```

Development: `npm run app:dev` (API on :8787, Vite UI on :5173).

Tests and checks:

```bash
npm run test:app
npm run typecheck && npm run typecheck:app
```

## Gmail setup (optional)
1. Create a Python venv at `.venv` and install `google-api-python-client google-auth-oauthlib`.
2. Put your OAuth client file at `backend/credentials.json`, run `python backend/gmail_test.py` once to authorise (creates `backend/token.json`).
3. Both files are git-ignored. Never commit them.

## Project layout
| Path | Purpose |
|---|---|
| `app/` | SQLite store, discovery, matching, CV, Gmail, API, MCP adapter, tests |
| `dashboard/` | React + TypeScript UI |
| `backend/` | Gmail helper scripts (Python) |
| `main.ts`, `server.ts`, `pipeline.ts`, `sourcing.ts` | Original MCP server |
| `docs/ASSISTANT.md` | Architecture, first-run checklist, limitations |

## Privacy
`data/`, databases, CVs, OAuth files and `.venv/` are git-ignored. The service binds to `127.0.0.1` only.
