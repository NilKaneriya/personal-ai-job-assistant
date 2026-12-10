
import os

from google.auth.exceptions import RefreshError
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build

SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]


def main():
    creds = None

    if os.path.exists("token.json"):
        creds = Credentials.from_authorized_user_file(
            "token.json", SCOPES
        )

    if creds and not creds.has_scopes(SCOPES):
        creds = None

    if creds and creds.expired and creds.refresh_token:
        try:
            creds.refresh(Request())
        except RefreshError:
            # Refresh token expired/revoked (invalid_grant): fall through to a fresh browser sign-in below.
            print("Saved Gmail token is no longer valid - opening browser to sign in again.")
            creds = None

    if not creds or not creds.valid:
        flow = InstalledAppFlow.from_client_secrets_file(
            "credentials.json", SCOPES
        )
        creds = flow.run_local_server(port=0)

    with open("token.json", "w", encoding="utf-8") as file:
        file.write(creds.to_json())

    service = build("gmail", "v1", credentials=creds)

    results = service.users().messages().list(
        userId="me",
        q="recruiter OR interview OR job application",
        maxResults=10,
    ).execute()

    messages = results.get("messages", [])
    print(f"\nFound {len(messages)} matching emails.")

    for message in messages:
        details = service.users().messages().get(
            userId="me",
            id=message["id"],
            format="metadata",
            metadataHeaders=["From", "Subject", "Date"],
        ).execute()

        headers = {
            h["name"]: h["value"]
            for h in details.get("payload", {}).get("headers", [])
        }

        print("-" * 40)
        print("From:", headers.get("From", "Unknown"))
        print("Subject:", headers.get("Subject", "No subject"))
        print("Date:", headers.get("Date", "Unknown"))


if __name__ == "__main__":
    main()
