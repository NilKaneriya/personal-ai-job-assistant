/**
 * Contact discovery for a job — ONLY from information the poster published in the posting itself
 * (emails / phone numbers written in the description), plus search links that YOU open manually.
 * No scraping of people's profiles, no personal-data harvesting, nothing is sent automatically.
 */
import type { MatchResult } from "./matching.js";
import type { JobRecord, Profile, Store } from "./store.js";

export interface FoundContact {
  kind: "email" | "phone" | "url";
  value: string;
  note: string;
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// UAE numbers only: +971 / 00971 prefixed, or local 05x / 04 / 02 style numbers.
const PHONE_RE = /(?:\+|00)971[\s-]?\(?0?\)?[\s-]?(?:5\d|[234679])[\s-]?\d{3}[\s-]?\d{4}|\b05\d[\s-]?\d{3}[\s-]?\d{4}\b/g;
const BLOCKED_EMAIL = /(^|[._-])(no[-_.]?reply|donotreply|do-not-reply|mailer-daemon|unsubscribe|privacy|abuse|postmaster)([._-]|@)|@(example\.|sentry|.*\.png|.*\.jpg)|\.(png|jpe?g|gif|svg|webp)$/i;
const ATS_DOMAIN = /@(greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|myworkday|linkedin\.com|indeed\.com|jooble\.org|naukri\.com|gmail\.com\.invalid)/i;
const GENERIC_HR = /^(hr|jobs?|careers?|recruit(ment|ing)?|talent|hiring|apply|people|cv|resume|vacanc(y|ies)|admin)(@|[._-])/i;

export function extractContacts(text: string | null | undefined): FoundContact[] {
  if (!text) return [];
  const out = new Map<string, FoundContact>();
  for (const m of text.match(EMAIL_RE) ?? []) {
    const e = m.replace(/[.,;:)]+$/, "").toLowerCase();
    if (BLOCKED_EMAIL.test(e) || ATS_DOMAIN.test(e)) continue;
    out.set(`email:${e}`, { kind: "email", value: e, note: GENERIC_HR.test(e) ? "Published HR/careers address" : "Email published in the posting" });
  }
  for (const m of text.match(PHONE_RE) ?? []) {
    const digits = m.replace(/[^\d+]/g, "").replace(/^00/, "+");
    const v = digits.startsWith("+") ? digits : "+971" + digits.replace(/^0/, "");
    out.set(`phone:${v}`, { kind: "phone", value: v, note: "UAE number published in the posting" });
  }
  return [...out.values()].slice(0, 10);
}

/** Search links for manual use. Nothing here is fetched or scraped by the app. */
export function manualLinks(job: Pick<JobRecord, "company" | "title">) {
  const c = encodeURIComponent(job.company);
  const t = encodeURIComponent(job.title);
  return [
    { label: `LinkedIn: recruiters at ${job.company}`, url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${job.company} recruiter OR "talent acquisition"`)}` },
    { label: `LinkedIn: people hiring for "${job.title}"`, url: `https://www.linkedin.com/search/results/content/?keywords=${encodeURIComponent(`hiring ${job.title} UAE`)}` },
    { label: `${job.company} careers / contact page (web search)`, url: `https://www.google.com/search?q=${c}+careers+contact+HR+UAE` },
    { label: `Other openings at ${job.company}`, url: `https://www.google.com/search?q=${c}+${t}+jobs+Dubai` },
  ];
}

export function extractAndStore(store: Store, jobId: number): FoundContact[] {
  const job = store.getJob(jobId);
  if (!job) return [];
  const found = extractContacts(`${job.description ?? ""}\n${job.applyUrl ?? ""}`);
  for (const f of found) store.addJobContact(jobId, f.kind, f.value, f.note);
  return found;
}

export interface OutreachDraft {
  channel: "email" | "linkedin" | "whatsapp";
  subject?: string;
  body: string;
}

/** Plain-text drafts built ONLY from your profile and this job's matched skills. You edit and send them yourself. */
export function buildDrafts(job: JobRecord, profile: Profile | null, match: MatchResult | null): OutreachDraft[] {
  const name = profile?.fullName || "[Your name]";
  const yrs = profile?.yearsExperience ? `${profile.yearsExperience}+ years of experience` : "relevant experience";
  const skills = (match?.matchedSkills ?? []).slice(0, 4);
  const skillLine = skills.length ? ` My background includes ${skills.join(", ")}.` : "";
  const role = job.title;
  return [
    {
      channel: "email",
      subject: `Application for ${role} — ${name}`,
      body: `Dear Hiring Team at ${job.company},\n\nI am writing to apply for the ${role} position${job.location ? ` in ${job.location}` : ""}. I have ${yrs}.${skillLine} I have attached my CV tailored to this role and would welcome the chance to discuss how I can contribute.\n\nThank you for your time.\n\nKind regards,\n${name}\n[Phone] | [LinkedIn URL]`,
    },
    {
      channel: "linkedin",
      body: `Hi [Name], I came across the ${role} opening at ${job.company}. I have ${yrs}.${skillLine} I've applied and would be glad to connect and share my CV. Thank you! — ${name}`,
    },
    {
      channel: "whatsapp",
      body: `Hello, this is ${name}. I'm interested in the ${role} role at ${job.company} (${job.location ?? "UAE"}). I have ${yrs}.${skillLine} May I send my CV here? Thank you.`,
    },
  ];
}
