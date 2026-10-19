# Security notes

Never commit: `backend/credentials.json`, `backend/token.json`, `.env`, `data/` (database, CVs, generated documents), `.venv/`.
These are git-ignored. If a secret is ever committed, revoke it in Google Cloud Console (OAuth client / token) and remove it from history.
Gmail access is read-only (`gmail.readonly`). The service binds to 127.0.0.1 only.
