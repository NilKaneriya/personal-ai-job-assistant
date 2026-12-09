/**
 * Job discovery service. Reuses the existing fetchers in ../sourcing.ts (public ATS/job-board JSON APIs, no keys),
 * normalizes results, filters to the profile's location/role preferences, deduplicates into SQLite and scores matches.
 *
 * Deliberately NOT included: LinkedIn (no unauthorized scraping; open original postings manually), paid APIs, and the
 * remote slug-registry refresh (a network call to a third-party repo that the dashboard does not need).
 */
import { globalState } from "../config.js";
import {
  fetchAshbyJobs,
  fetchGreenhouseJobs,
  fetchLeverJobs,
  fetchRemoteOKJobs,
  fetchRemotiveJobs,
  fetchSmartRecruitersJobs,
  fetchWorkdayJobs,
  type RawCommunityJob,
} from "../sourcing.js";
import { defaultProfile } from "./defaults.js";
import { extractAndStore } from "./contacts.js";
import { fetchJooble, fetchJSearch, fetchLinkedIn } from "./portals.js";
import { deterministicMatcher, hasTerm, type Matcher } from "./matching.js";
import { rawToNewJob } from "./normalize.js";
import type { Profile, Store } from "./store.js";

export const SOURCE_NAMES = ["linkedin", "jooble", "jsearch", "greenhouse", "lever", "ashby", "workday", "smartrecruiters", "remotive", "remoteok"] as const;
export type SourceName = (typeof SOURCE_NAMES)[number];

export type SourceFetcher = () => Promise<RawCommunityJob[]>;
export type SourceMap = Record<string, SourceFetcher>;

export interface SearchOptions {
  query?: string;
  sources?: string[];
  /** Override the fetchers (used by tests). */
  fetchers?: SourceMap;
  matcher?: Matcher;
  timeoutMs?: number;
}

export interface SearchSummary {
  runId: number;
  fetched: number;
  accepted: number;
  created: number;
  duplicates: number;
  bySource: Record<string, { fetched: number; accepted: number; error?: string; note?: string }>;
}

const UAE_RE = /\b(uae|united arab emirates|dubai|abu dhabi|sharjah|ajman|ras al khaimah|fujairah|umm al quwain|al ain|middle east|mena|emea|gcc)\b/i;
const REMOTE_HINT_RE = /\b(remote|remotely|worldwide|anywhere|global|work from home|wfh)\b/i;
const GENERIC_WORDS_RE = /\b(fully|remote|remotely|friendly|worldwide|anywhere|global|globally|any|location|international|travel|required|optional|or|and|the|in|of|work|from|home|wfh)\b/gi;

/** Does the job location satisfy the profile? UAE always; remote only when accepted and not tied to any other place. */
export function locationAccepted(loc: string, profile: Profile): boolean {
  if (!loc) return false;
  if (UAE_RE.test(loc)) return true;
  if (!profile.acceptRemote || !REMOTE_HINT_RE.test(loc)) return false;
  // Anything left after removing generic remote wording (a city, country or region) ties the role to that place.
  return loc.replace(GENERIC_WORDS_RE, " ").replace(/[^a-z]+/gi, "").length === 0;
}

export function titleRelevant(title: string, profile: Profile, query?: string): boolean {
  if (query) return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hasTerm(title, w));
  const roles = [...profile.primaryRoles, ...profile.secondaryRoles].map((r) => r.toLowerCase().trim()).filter(Boolean);
  const t = title.toLowerCase();
  if (roles.some((r) => t.includes(r))) return true;
  return [...profile.primaryKeywords, ...profile.secondaryKeywords].some((k) => k.trim() && hasTerm(title, k.trim()));
}

export function buildFetchers(profile: Profile): SourceMap {
  const kw = [...new Set([...profile.primaryKeywords, ...profile.secondaryKeywords].map((k) => k.toLowerCase().trim()).filter((k) => k.length >= 2))];
  const roles = [...profile.primaryRoles, ...profile.secondaryRoles];
  const skills = profile.skills;
  // location "" => the fetchers' own (US-oriented) location filter is bypassed; locationAccepted() applies ours.
  // years 0 => their seniority blocklist is bypassed; the matcher scores seniority fit instead.
  const loc = "";
  const gh = [...new Set([...globalState.cachedGreenhouseSlugs, ...profile.companyBoards.greenhouse])];
  const lv = [...new Set([...globalState.cachedLeverSlugs, ...profile.companyBoards.lever])];
  const ab = [...new Set([...globalState.cachedAshbySlugs, ...profile.companyBoards.ashby])];
  return {
    linkedin: () => fetchLinkedIn(profile),
    jooble: () => fetchJooble(profile),
    jsearch: () => fetchJSearch(profile),
    greenhouse: () => fetchGreenhouseJobs(gh, kw, roles, loc, true, 0),
    lever: () => fetchLeverJobs(lv, kw, roles, loc, true, 0),
    ashby: () => fetchAshbyJobs(ab, kw, roles, loc, true, 0),
    workday: () => fetchWorkdayJobs(globalState.cachedWorkdayDirectory, kw, roles, loc, true, 0),
    smartrecruiters: () => fetchSmartRecruitersJobs(globalState.cachedSmartRecruitersDirectory, kw, roles, loc, true, 0),
    remotive: () => fetchRemotiveJobs(kw, skills, roles, loc, true, 0),
    remoteok: () => fetchRemoteOKJobs(kw, skills, roles, loc, true, 0),
  };
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

export function scoreJob(store: Store, jobId: number, profile: Profile, matcher: Matcher = deterministicMatcher) {
  const job = store.getJob(jobId);
  if (!job) return;
  const m = matcher(job, profile);
  store.saveMatch(jobId, m.score, m.matcher, m);
}

export function rescoreAll(store: Store, matcher: Matcher = deterministicMatcher): number {
  const profile = store.getProfile() ?? { ...defaultProfile(), updatedAt: "" };
  const { jobs } = store.listJobs({ limit: 500 });
  for (const j of jobs) scoreJob(store, j.id, profile, matcher);
  return jobs.length;
}

export async function searchJobs(store: Store, opts: SearchOptions = {}): Promise<SearchSummary> {
  const profile = store.getProfile() ?? { ...defaultProfile(), updatedAt: "" };
  const fetchers = opts.fetchers ?? buildFetchers(profile);
  const names = (opts.sources?.length ? opts.sources : Object.keys(fetchers)).filter((n) => fetchers[n]);
  const runId = store.startRun({ query: opts.query ?? null, location: profile.location }, names);
  const timeout = opts.timeoutMs ?? 90_000;

  const settled = await Promise.all(
    names.map(async (name) => {
      try {
        return { name, jobs: await withTimeout(fetchers[name](), timeout, name), error: undefined as string | undefined };
      } catch (e) {
        return { name, jobs: [] as RawCommunityJob[], error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );

  const summary: SearchSummary = { runId, fetched: 0, accepted: 0, created: 0, duplicates: 0, bySource: {} };
  for (const s of settled) {
    const accepted = s.jobs.filter((r) => r.title && r.company && locationAccepted(r.location, profile) && titleRelevant(r.title, profile, opts.query));
    summary.fetched += s.jobs.length;
    summary.accepted += accepted.length;
    const entry: SearchSummary["bySource"][string] = { fetched: s.jobs.length, accepted: accepted.length };
    if (s.error) {
      entry.error = s.error;
      store.addSourceError(runId, s.name, s.error);
    } else if (s.jobs.length === 0) {
      // The shared fetchers swallow network errors, so "nothing returned" can mean no match OR an unreachable source.
      entry.note = "returned no matching postings (or the source was unreachable)";
    }
    summary.bySource[s.name] = entry;
    store.tx(() => {
      for (const r of accepted) {
        const { id, created } = store.upsertJob(rawToNewJob(r));
        if (created) summary.created++;
        else summary.duplicates++;
        scoreJob(store, id, profile, opts.matcher);
        extractAndStore(store, id);
      }
    });
  }
  store.finishRun(runId, summary.fetched, summary.created, summary.duplicates);
  return summary;
}
