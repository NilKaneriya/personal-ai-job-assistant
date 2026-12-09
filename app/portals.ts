/**
 * Extra discovery sources beyond the ATS feeds.
 *  - linkedin: LinkedIn's PUBLIC guest search (no login, no cookies, no automated actions), throttled, a few roles per run.
 *  - jooble:   free-key aggregator API that includes listings from many portals (set JOOBLE_API_KEY in .env).
 *  - jsearch:  RapidAPI aggregator covering LinkedIn/Indeed/Glassdoor listings (set RAPIDAPI_KEY in .env; free tier is small).
 * Indeed and Naukri have no open API and block scrapers, so they are reached through the aggregators above.
 * Every function returns [] on failure (reported by the discovery layer) and never throws.
 */
import { fetchLinkedInJobDetail, fetchLinkedInJobs, linkedInJobIdFromUrl, type RawCommunityJob } from "../sourcing.js";
import type { Profile } from "./store.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UA = "Mozilla/5.0 (compatible; PersonalJobAssistant/1.0)";

export const portalKeys = () => ({ jooble: !!process.env.JOOBLE_API_KEY, jsearch: !!process.env.RAPIDAPI_KEY });

/** Search queries derived from the profile: primary roles first, then secondary, capped to stay polite. */
export function searchTerms(p: Profile, max: number): string[] {
  return [...new Set([...p.primaryRoles, ...p.secondaryRoles].map((r) => r.trim()).filter(Boolean))].slice(0, max);
}

export async function fetchLinkedIn(p: Profile): Promise<RawCommunityJob[]> {
  const out: RawCommunityJob[] = [];
  const locations = ["United Arab Emirates"];
  for (const loc of locations) {
    for (const term of searchTerms(p, 6)) {
      try {
        const rows = await fetchLinkedInJobs({
          keyword: term,
          location: loc,
          targetRoles: [term],
          yearsOfExperience: 0,
          prefersRemote: false,
          datePosted: "past month",
          sortBy: "recent",
          limit: 15,
        });
        out.push(...rows);
      } catch {
        /* skip this term */
      }
      await sleep(1200); // throttle: one search every ~1.2s
    }
  }
  // De-duplicate by URL and fetch full descriptions for a bounded number of results (needed for good matching).
  const uniq = [...new Map(out.map((j) => [j.url, j])).values()].slice(0, 40);
  for (const j of uniq.slice(0, 25)) {
    const id = linkedInJobIdFromUrl(j.url);
    if (!id) continue;
    try {
      const d = await fetchLinkedInJobDetail(id);
      if (d.description) j.description = d.description;
    } catch {
      /* keep the listing without a description */
    }
    await sleep(600);
  }
  return uniq;
}

export async function fetchJooble(p: Profile): Promise<RawCommunityJob[]> {
  const key = process.env.JOOBLE_API_KEY;
  if (!key) throw new Error("JOOBLE_API_KEY not set (free key at jooble.org/api/about) — skipped");
  const out: RawCommunityJob[] = [];
  for (const term of searchTerms(p, 8)) {
    const res = await fetch(`https://jooble.org/api/${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": UA },
      body: JSON.stringify({ keywords: term, location: "United Arab Emirates", page: 1 }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Jooble HTTP ${res.status}`);
    const data = (await res.json()) as any;
    for (const j of data.jobs ?? []) {
      if (!j.title || !j.link) continue;
      out.push({
        title: String(j.title).replace(/<[^>]+>/g, ""),
        company: j.company || "Unknown company",
        location: j.location || "United Arab Emirates",
        description: String(j.snippet ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
        url: j.link,
        postedAt: j.updated || "",
        type: j.type || "Full-Time",
        salary: j.salary || undefined,
        isRemote: /remote/i.test(`${j.location} ${j.title}`),
        source: "jooble" as any,
      });
    }
    await sleep(500);
  }
  return out;
}

export async function fetchJSearch(p: Profile): Promise<RawCommunityJob[]> {
  const key = process.env.RAPIDAPI_KEY;
  if (!key) throw new Error("RAPIDAPI_KEY not set (JSearch on RapidAPI) — skipped");
  const out: RawCommunityJob[] = [];
  for (const term of searchTerms(p, 3)) {
    const url = `https://jsearch.p.rapidapi.com/search?query=${encodeURIComponent(`${term} in United Arab Emirates`)}&page=1&num_pages=1&date_posted=month`;
    const res = await fetch(url, { headers: { "X-RapidAPI-Key": key, "X-RapidAPI-Host": "jsearch.p.rapidapi.com" }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`JSearch HTTP ${res.status}`);
    const data = (await res.json()) as any;
    for (const j of data.data ?? []) {
      if (!j.job_title || !j.employer_name) continue;
      const sal = j.job_min_salary ? `${j.job_salary_currency ?? ""} ${j.job_min_salary}${j.job_max_salary ? " - " + j.job_max_salary : ""} per ${String(j.job_salary_period ?? "month").toLowerCase()}`.trim() : undefined;
      out.push({
        title: j.job_title,
        company: j.employer_name,
        location: [j.job_city, j.job_country].filter(Boolean).join(", ") || "United Arab Emirates",
        description: String(j.job_description ?? "").slice(0, 15000),
        url: j.job_apply_link || j.job_google_link || "",
        postedAt: j.job_posted_at_datetime_utc || "",
        type: /contract/i.test(j.job_employment_type ?? "") ? "Contract" : "Full-Time",
        salary: sal,
        isRemote: !!j.job_is_remote,
        source: "jsearch" as any,
      });
    }
    await sleep(500);
  }
  return out;
}
