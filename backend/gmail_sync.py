"""Read-only Gmail metadata fetcher used by the job-assistant API.

* Scope is fixed to gmail.readonly. This script can never send, modify or delete mail.
* Fetches only metadata headers (From, Subject, Date) and Gmail's short snippet — never full bodies or attachments.
* Never prints credentials/tokens. Output is a single JSON document on stdout; errors are reported as JSON too.
* Never starts an interactive OAuth flow (that is what gmail_test.py is for); it only reuses/refreshes token.json.

Usage:
    python gmail_sync.py --check
    python gmail_sync.py --max 25 --days 60
"""

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]
TOKEN_PATH = os.path.join(HERE, "token.json")
CREDENTIALS_PATH = os.path.join(HERE, "credentials.json")

# Narrow, job-search specific query (Gmail search syntax).
QUERY_TEMPLATE = (
    '(recruiter OR interview OR "your application" OR "application received" OR "job application" '
    'OR "thank you for applying" OR "we received your application" OR "next steps" OR "job opportunity" '
    'OR "position" OR "hiring") newer_than:{days}d -category:promotions -category:social'
)


def fail(code, message, exit_code=2):
    print(json.dumps({"ok": False, "error": {"code": code, "message": message}}))
    sys.exit(exit_code)


def load_credentials():
    if not os.path.exists(CREDENTIALS_PATH):
        fail("missing_credentials", "backend/credentials.json is missing")
    if not os.path.exists(TOKEN_PATH):
        fail("missing_token", "backend/token.json is missing; run backend/gmail_test.py once to authorise")
    try:
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
    except ImportError:
        fail("missing_dependency", "Google client libraries are not installed in the .venv")

    try:
        creds = Credentials.from_authorized_user_file(TOKEN_PATH, SCOPES)
    except Exception:
        fail("invalid_token", "token.json could not be read; re-run backend/gmail_test.py")

    if not creds.has_scopes(SCOPES):
        fail("wrong_scope", "token.json does not have the gmail.readonly scope; re-run backend/gmail_test.py")

    if creds.expired and creds.refresh_token:
        try:
            creds.refresh(Request())
            with open(TOKEN_PATH, "w", encoding="utf-8") as f:
                f.write(creds.to_json())
        except Exception:
            fail("expired_token", "Gmail token expired and could not be refreshed; re-run backend/gmail_test.py")
    if not creds.valid:
        fail("invalid_token", "Gmail credentials are not valid; re-run backend/gmail_test.py")
    return creds


def fetch(max_results, days):
    from googleapiclient.discovery import build

    creds = load_credentials()
    service = build("gmail", "v1", credentials=creds, cache_discovery=False)
    listing = (
        service.users()
        .messages()
        .list(userId="me", q=QUERY_TEMPLATE.format(days=days), maxResults=max_results)
        .execute()
    )
    out = []
    for m in listing.get("messages", []):
        d = (
            service.users()
            .messages()
            .get(userId="me", id=m["id"], format="metadata", metadataHeaders=["From", "Subject", "Date"])
            .execute()
        )
        headers = {h["name"].lower(): h["value"] for h in d.get("payload", {}).get("headers", [])}
        out.append(
            {
                "id": d["id"],
                "threadId": d.get("threadId"),
                "from": headers.get("from", ""),
                "subject": headers.get("subject", ""),
                "date": headers.get("date", ""),
                "internalDate": d.get("internalDate"),
                "snippet": (d.get("snippet") or "")[:300],
            }
        )
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="validate credentials only")
    ap.add_argument("--max", type=int, default=25)
    ap.add_argument("--days", type=int, default=60)
    args = ap.parse_args()
    max_results = max(1, min(args.max, 100))
    days = max(1, min(args.days, 365))
    try:
        if args.check:
            load_credentials()
            print(json.dumps({"ok": True, "scope": SCOPES[0]}))
            return
        print(json.dumps({"ok": True, "messages": fetch(max_results, days)}))
    except SystemExit:
        raise
    except Exception as e:  # never leak token contents; report the exception class only
        fail("gmail_error", f"Gmail request failed ({type(e).__name__})")


if __name__ == "__main__":
    main()
