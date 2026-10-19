/** Convert raw source postings into the common NewJob format. Never invents salary or dates. */
import type { RawCommunityJob } from "../sourcing.js";
import type { NewJob } from "./store.js";

export interface ParsedSalary {
  text: string;
  min: number | null; // MONTHLY amounts in `currency` (annual figures are divided by 12; hourly is not converted)
  max: number | null;
  currency: string | null;
  period: "month" | "year" | "hour" | "unknown";
}

const CURRENCY_TOKENS: [RegExp, string][] = [
  [/\bAED\b|\bdhs?\b|\bdirhams?\b/i, "AED"],
  [/\bUSD\b|\$/i, "USD"],
  [/\bEUR\b|€/i, "EUR"],
  [/\bGBP\b|£/i, "GBP"],
  [/\bSAR\b/i, "SAR"],
  [/\bINR\b|₹/i, "INR"],
  [/\bCAD\b/i, "CAD"],
];

function num(s: string): number {
  const m = s.toLowerCase().replace(/,/g, "");
  const v = parseFloat(m);
  return /k$/.test(m) ? v * 1000 : v;
}

/** Parse an advertised salary string. Numbers are only set when a currency is clearly present. */
export function parseSalary(text?: string | null): ParsedSalary | null {
  if (!text) return null;
  const t = text.trim();
  if (!t) return null;
  const cur = CURRENCY_TOKENS.find(([re]) => re.test(t))?.[1] ?? null;
  const nums = [...t.matchAll(/(\d[\d,]*(?:\.\d+)?\s?k?)(?![a-z])/gi)]
    .map((m) => num(m[1].replace(/\s/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!cur || !nums.length) return { text: t, min: null, max: null, currency: cur, period: "unknown" };
  const period: ParsedSalary["period"] = /\b(hour|hr|hourly)\b|\/h\b/i.test(t)
    ? "hour"
    : /\b(year|yr|annum|annual|annually|p\.?a\.?)\b|\/y(ea)?r\b/i.test(t)
      ? "year"
      : /\b(month|monthly|mo|pcm)\b|\/m(o|onth)?\b/i.test(t)
        ? "month"
        : "unknown";
  const a = nums[0];
  const b = nums.length > 1 ? nums[1] : nums[0];
  let lo = Math.min(a, b);
  let hi = Math.max(a, b);
  if (period === "hour") return { text: t, min: null, max: null, currency: cur, period };
  if (period === "year") [lo, hi] = [lo / 12, hi / 12];
  // No stated period and an implausibly large figure: keep the text, leave numbers unset rather than guess.
  if (period === "unknown" && hi > 1_000_000) return { text: t, min: null, max: null, currency: cur, period };
  return { text: t, min: Math.round(lo), max: Math.round(hi), currency: cur, period };
}

function safeIso(s?: string): string | null {
  if (!s) return null;
  const d = Date.parse(s);
  return Number.isNaN(d) ? null : new Date(d).toISOString(); // relative strings like "4 hours ago" are not stored as dates
}

export function rawToNewJob(r: RawCommunityJob): NewJob {
  const sal = parseSalary(r.salary);
  return {
    title: r.title,
    company: r.company,
    location: r.location && r.location !== "Not specified" ? r.location : null,
    salaryText: sal?.text ?? null,
    salaryMin: sal?.min ?? null,
    salaryMax: sal?.max ?? null,
    salaryCurrency: sal?.currency ?? null,
    salaryPeriod: sal?.period ?? null,
    description: r.description || null,
    source: r.source,
    sourceUrl: r.url,
    applyUrl: r.applyUrl ?? r.url,
    postedAt: safeIso(r.postedAt),
    employmentType: r.type || null,
    isRemote: r.isRemote,
  };
}
