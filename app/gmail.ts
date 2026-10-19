/**
 * Gmail integration (READ-ONLY). The Python helper (backend/gmail_sync.py) fetches metadata + snippets; this module
 * classifies them, matches them to tracked applications and stores only a small reference record.
 * There is intentionally no send/modify/delete code path anywhere in this project.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, type Store } from "./store.js";

export interface GmailMessage {
  id: string;
  threadId?: string | null;
  from: string;
  subject: string;
  date: string;
  internalDate?: string | null;
  snippet: string;
}
export type GmailFetcher = (opts: { max: number; days: number }) => Promise<GmailMessage[]>;

export class GmailError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const BACKEND = path.join(APP_ROOT, "backend");
const venvPython = () => {
  const win = path.join(APP_ROOT, ".venv", "Scripts", "python.exe");
  const nix = path.join(APP_ROOT, ".venv", "bin", "python");
  return fs.existsSync(win) ? win : fs.existsSync(nix) ? nix : null;
};

/** Which Gmail integration files exist (names only — contents are never read or returned). */
export function gmailFileStatus() {
  return {
    venv: !!venvPython(),
    script: fs.existsSync(path.join(BACKEND, "gmail_sync.py")),
    credentialsFile: fs.existsSync(path.join(BACKEND, "credentials.json")),
    tokenFile: fs.existsSync(path.join(BACKEND, "token.json")),
    scope: "https://www.googleapis.com/auth/gmail.readonly",
  };
}

function runPython(args: string[]): Promise<any> {
  const py = venvPython();
  if (!py) return Promise.reject(new GmailError("missing_venv", "Python .venv not found"));
  return new Promise((resolve, reject) => {
    const child = spawn(py, ["-I", path.join(BACKEND, "gmail_sync.py"), ...args], { cwd: BACKEND, windowsHide: true });
    let out = "";
    const timer = setTimeout(() => (child.kill(), reject(new GmailError("timeout", "Gmail request timed out"))), 60_000);
    child.stdout.on("data", (d) => (out += d));
    child.on("error", () => reject(new GmailError("spawn_failed", "Could not start the Python helper")));
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const j = JSON.parse(out);
        if (j.ok) resolve(j);
        else reject(new GmailError(j.error?.code ?? "gmail_error", j.error?.message ?? "Gmail error"));
      } catch {
        reject(new GmailError("bad_output", "Gmail helper returned unreadable output"));
      }
    });
  });
}

export const liveFetcher: GmailFetcher = async ({ max, days }) => (await runPython(["--max", String(max), "--days", String(days)])).messages as GmailMessage[];
export const checkGmail = async () => {
  await runPython(["--check"]);
  return true;
};

// ---------- classification ----------
export type EmailCategory = "interview_invitation" | "application_acknowledgment" | "rejection" | "recruiter_outreach" | "other_job_related";

export function classifyEmail(subject: string, snippet: string): EmailCategory {
  const t = `${subject}\n${snippet}`.toLowerCase();
  if (/(unfortunately|regret to inform|not (be )?moving forward|will not be proceeding|decided to (move|proceed) (forward )?with (other|another)|not selected|unsuccessful)/.test(t)) return "rejection";
  if (/(interview|schedule a (call|chat|time)|availability|phone screen|technical (round|assessment)|meet with)/.test(t)) return "interview_invitation";
  if (/(thank you for applying|thanks for applying|we('ve| have) received your application|application (received|submitted)|your application (to|for|has been)|indeed application|application (confirmation|for))/.test(t)) return "application_acknowledgment";
  if (/(recruiter|talent acquisition|opportunity|are you open|reaching out|came across your (profile|cv|resume)|hiring)/.test(t)) return "recruiter_outreach";
  return "other_job_related";
}

const CATEGORY_LABEL: Record<EmailCategory, string> = {
  interview_invitation: "Interview-related",
  application_acknowledgment: "Application acknowledgment",
  rejection: "Rejection",
  recruiter_outreach: "Recruiter outreach",
  other_job_related: "Job-related",
};

export function parseSender(from: string): { name: string | null; email: string | null } {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || null, email: m[2].trim().toLowerCase() };
  const e = from.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  return { name: null, email: e ? e[0].toLowerCase() : null };
}

const GENERIC_DOMAINS = new Set(["gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "linkedin.com", "greenhouse.io", "lever.co", "ashbyhq.com", "smartrecruiters.com", "myworkday.com"]);
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Match an email to a tracked application by company name in sender/subject/snippet. Returns the best (longest) match. */
export function matchApplication(store: Store, msg: GmailMessage): { applicationId: number; company: string } | null {
  const hay = squash(`${msg.from} ${msg.subject} ${msg.snippet}`);
  let best: { applicationId: number; company: string; len: number } | null = null;
  for (const a of store.listApplications()) {
    const c = squash(a.company.replace(/\b(llc|ltd|inc|fz|fzco|limited|pjsc)\b/gi, ""));
    if (c.length >= 3 && hay.includes(c) && (!best || c.length > best.len)) best = { applicationId: a.id, company: a.company, len: c.length };
  }
  return best;
}

function toIso(msg: GmailMessage): string | null {
  if (msg.internalDate && /^\d+$/.test(msg.internalDate)) return new Date(Number(msg.internalDate)).toISOString();
  const t = Date.parse(msg.date);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export async function syncEmails(store: Store, fetcher: GmailFetcher = liveFetcher, opts: { max?: number; days?: number } = {}) {
  const messages = await fetcher({ max: opts.max ?? 25, days: opts.days ?? 60 });
  let created = 0;
  let matched = 0;
  store.tx(() => {
    for (const m of messages) {
      const category = classifyEmail(m.subject, m.snippet);
      const sender = parseSender(m.from);
      const contactId =
        sender.email && !GENERIC_DOMAINS.has(sender.email.split("@")[1] ?? "") ? store.upsertContact(sender.email, sender.name) : null;
      const app = matchApplication(store, m);
      const snippet = m.snippet.replace(/\s+/g, " ").trim().slice(0, 200);
      const summary = `${CATEGORY_LABEL[category]} from ${sender.name ?? sender.email ?? "unknown sender"}${app ? ` (matches ${app.company})` : ""}: ${m.subject || "(no subject)"}`;
      const r = store.upsertEmailRef({
        gmailMessageId: m.id,
        threadId: m.threadId,
        from: m.from,
        subject: m.subject,
        snippet,
        receivedAt: toIso(m),
        category,
        summary,
        contactId,
        applicationId: app?.applicationId ?? null,
      });
      if (r.created) {
        created++;
        if (app) matched++;
      }
    }
  });
  return { fetched: messages.length, created, matchedToApplications: matched };
}
