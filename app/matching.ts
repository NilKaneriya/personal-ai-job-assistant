/**
 * Deterministic, explainable job-to-profile matching. No external AI, no network.
 * The score is a heuristic fit indicator (0-100), NOT a probability of being hired.
 * Modular: swap `Matcher` implementations (e.g. a local model) without touching callers.
 */
import type { JobRecord, Profile } from "./store.js";

export interface MatchComponent {
  name: string;
  points: number;
  max: number;
  note: string;
}
export interface MatchResult {
  score: number;
  label: "Strong fit" | "Possible fit" | "Weak fit";
  summary: string;
  components: MatchComponent[];
  matchedSkills: string[];
  missingSkills: string[];
  uncertain: string[];
  matcher: string;
  disclaimer: string;
}
export type Matcher = (job: JobRecord, profile: Profile) => MatchResult;

export const SKILL_LEXICON = [
  "unity", "unity3d", "c#", ".net", "unreal", "c++", "gameplay", "shaders", "shader graph", "hlsl", "vr", "ar", "xr",
  "mobile", "ios", "android", "multiplayer", "netcode", "photon", "mirror", "python", "machine learning", "llm", "pytorch",
  "tensorflow", "react", "typescript", "javascript", "node.js", "sql", "docker", "aws", "git", "agile", "ui toolkit",
  "dots", "ecs", "addressables", "urp", "hdrp", "blender", "3d", "physics", "optimization", "profiling", "rest api",
  "openai", "langchain", "rag", "nlp", "computer vision", "fastapi", "django", "flask", "java", "kotlin", "swift", "godot",
  "ai", "animation", "game design", "scrum", "ci/cd", "azure", "gcp", "kubernetes",
];
// Too generic to report as a "missing" requirement.
const GENERIC = new Set(["ai", "ar", "vr", "xr", "3d", "git", "agile", "scrum", "mobile"]);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function hasTerm(text: string, term: string): boolean {
  const t = term.toLowerCase();
  const wordy = /^[a-z0-9]/.test(t) && /[a-z0-9]$/.test(t);
  const re = wordy ? new RegExp(`(^|[^a-z0-9+#])${esc(t)}($|[^a-z0-9+#])`, "i") : new RegExp(esc(t), "i");
  return re.test(text.toLowerCase());
}

const UAE_RE = /\b(uae|united arab emirates|dubai|abu dhabi|sharjah|ajman|ras al khaimah|fujairah|umm al quwain|al ain)\b/i;

export function requiredYears(text: string): number | null {
  let best: number | null = null;
  for (const m of text.matchAll(/(\d{1,2})\s*(?:\+|plus)?\s*(?:-|to|–)?\s*(\d{1,2})?\s*\+?\s*years?/gi)) {
    const ctx = text.slice(Math.max(0, (m.index ?? 0) - 40), (m.index ?? 0) + 70).toLowerCase();
    if (!/experience|exp\b|background|professional|developing|development/.test(ctx)) continue;
    const n = parseInt(m[1], 10);
    if (n > 0 && n < 30) best = best == null ? n : Math.max(best, n);
  }
  return best;
}

function labelFor(score: number): MatchResult["label"] {
  return score >= 70 ? "Strong fit" : score >= 45 ? "Possible fit" : "Weak fit";
}

export const deterministicMatcher: Matcher = (job, profile) => {
  const title = job.title.toLowerCase();
  const text = `${job.title}\n${job.description ?? ""}`;
  const components: MatchComponent[] = [];
  const uncertain: string[] = [];

  // 1) Title / role relevance (30)
  const roleHit = (roles: string[]) => roles.some((r) => r.trim() && title.includes(r.trim().toLowerCase()));
  const kwHit = (kws: string[]) => kws.filter((k) => k.trim() && hasTerm(title, k.trim()));
  let rolePts = 0;
  let roleNote = "Title does not match your target roles or keywords";
  if (roleHit(profile.primaryRoles)) {
    rolePts = 30;
    roleNote = "Title matches a primary target role";
  } else if (kwHit(profile.primaryKeywords).length) {
    rolePts = 24;
    roleNote = `Title contains primary keyword(s): ${kwHit(profile.primaryKeywords).join(", ")}`;
  } else if (roleHit(profile.secondaryRoles)) {
    rolePts = 20;
    roleNote = "Title matches a secondary target role";
  } else if (kwHit(profile.secondaryKeywords).length) {
    rolePts = 14;
    roleNote = `Title contains secondary keyword(s): ${kwHit(profile.secondaryKeywords).join(", ")}`;
  }
  components.push({ name: "Role relevance", points: rolePts, max: 30, note: roleNote });

  // 2) Skills (25)
  const mine = profile.skills.map((s) => s.toLowerCase());
  const lexicon = [...new Set([...SKILL_LEXICON, ...mine])];
  const inJob = lexicon.filter((s) => hasTerm(text, s));
  const matched = inJob.filter((s) => mine.includes(s));
  const missing = inJob.filter((s) => !mine.includes(s) && !GENERIC.has(s)).slice(0, 12);
  let skillPts = 12;
  let skillNote: string;
  if (!mine.length) {
    skillNote = "No skills in your profile yet; skills not scored";
    uncertain.push("Profile has no skills listed, so skill overlap could not be assessed");
  } else if (!inJob.length) {
    skillNote = "Job text lists no recognizable skills";
    uncertain.push("No recognizable skills found in the job text");
  } else {
    skillPts = Math.round(25 * (matched.length / Math.max(1, matched.length + missing.length)));
    skillNote = `${matched.length} matched, ${missing.length} not in your profile`;
  }
  components.push({ name: "Skills", points: skillPts, max: 25, note: skillNote });

  // 3) Experience (10)
  const req = requiredYears(text);
  let expPts = 5;
  let expNote = "Job does not state required years";
  if (req != null && profile.yearsExperience != null) {
    if (profile.yearsExperience >= req) {
      expPts = 10;
      expNote = `Asks ${req}+ years; you have ~${profile.yearsExperience}`;
    } else if (profile.yearsExperience >= req - 1) {
      expPts = 6;
      expNote = `Asks ${req}+ years; you have ~${profile.yearsExperience} (slightly below)`;
    } else {
      expPts = 1;
      expNote = `Asks ${req}+ years; you have ~${profile.yearsExperience}`;
    }
  } else if (req != null) uncertain.push(`Job asks ${req}+ years but your years of experience is not set`);
  components.push({ name: "Experience", points: expPts, max: 10, note: expNote });

  // 4) Location & arrangement (15)
  const loc = job.location ?? "";
  const isUae = UAE_RE.test(loc);
  const remote = job.isRemote === true || /remote/i.test(loc);
  let locPts = 0;
  let locNote: string;
  if (isUae) {
    locPts = /dubai/i.test(loc) ? 15 : 13;
    locNote = `Located in the UAE (${loc})`;
  } else if (remote && profile.acceptRemote) {
    locPts = 9;
    locNote = "Remote role (you accept remote)";
  } else if (remote) {
    locPts = 3;
    locNote = "Remote role, but remote is not in your preferences";
  } else if (!loc) {
    locPts = 5;
    locNote = "Location not provided by the source";
    uncertain.push("Location not provided by the source");
  } else if (profile.acceptRelocation) {
    locPts = 5;
    locNote = `Outside the UAE (${loc}); you accept relocation`;
  } else {
    locNote = `Outside the UAE (${loc})`;
  }
  components.push({ name: "Location", points: locPts, max: 15, note: locNote });

  // 5) Salary (10) — only advertised salaries are compared; unknown gets neutral credit and is flagged, never estimated.
  const target = profile.salaryPrimaryMin ?? profile.salarySecondaryMin;
  let salPts = 5;
  let salNote = "Salary not advertised (unknown); not estimated";
  if (job.salaryKind === "advertised" && (job.salaryMin || job.salaryMax) && job.salaryCurrency === profile.currency && target) {
    const top = job.salaryMax ?? job.salaryMin!;
    if (top >= target) {
      salPts = 10;
      salNote = `Advertised up to ${profile.currency} ${top.toLocaleString("en-US")}/mo vs your ${target.toLocaleString("en-US")} target`;
    } else {
      salPts = Math.max(0, Math.round((top / target) * 8));
      salNote = `Advertised up to ${profile.currency} ${top.toLocaleString("en-US")}/mo, below your ${target.toLocaleString("en-US")} target`;
    }
  } else if (job.salaryKind === "advertised") {
    salNote = `Salary advertised (${job.salaryText ?? "see posting"}) but not comparable to ${profile.currency}/month`;
    uncertain.push("Advertised salary is in a different currency or period and was not compared");
  } else uncertain.push("Salary not advertised");
  components.push({ name: "Salary", points: salPts, max: 10, note: salNote });

  // 6) Description relevance (10)
  const kws = [...profile.primaryKeywords, ...profile.secondaryKeywords].filter(Boolean);
  const kwFound = kws.filter((k) => hasTerm(text, k));
  const descPts = kws.length ? Math.round(10 * Math.min(1, kwFound.length / Math.max(3, Math.ceil(kws.length / 3)))) : 5;
  components.push({
    name: "Description relevance",
    points: descPts,
    max: 10,
    note: kws.length ? `${kwFound.length} of your keywords appear in the posting` : "No keywords configured",
  });
  if (!job.description) uncertain.push("No description from the source; score uses title and metadata only");

  const score = Math.max(0, Math.min(100, components.reduce((a, c) => a + c.points, 0)));
  const best = [...components].sort((a, b) => b.points / b.max - a.points / a.max)[0];
  const summary = `${labelFor(score)} (${score}/100). Strongest area: ${best.name.toLowerCase()} — ${best.note}.${
    missing.length ? ` Not found in your profile: ${missing.slice(0, 5).join(", ")}.` : ""
  }`;
  return {
    score,
    label: labelFor(score),
    summary,
    components,
    matchedSkills: matched,
    missingSkills: missing,
    uncertain,
    matcher: "deterministic-v1",
    disclaimer: "A heuristic comparison of this posting with your profile. It is not a prediction of hiring outcome.",
  };
};
