export interface Job {
  id: number;
  title: string;
  company: string;
  location: string | null;
  salaryText: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryKind: "advertised" | "unknown";
  description: string | null;
  source: string;
  sourceUrl: string | null;
  applyUrl: string | null;
  postedAt: string | null;
  discoveredAt: string;
  retrievedAt: string;
  employmentType: string | null;
  isRemote: boolean | null;
  isSeed: boolean;
  saved: boolean;
  score: number | null;
  applicationStatus: string | null;
}

export interface MatchResult {
  score: number;
  label: string;
  summary: string;
  components: { name: string; points: number; max: number; note: string }[];
  matchedSkills: string[];
  missingSkills: string[];
  uncertain: string[];
  matcher: string;
  disclaimer: string;
}

export interface Application {
  id: number;
  jobId: number;
  status: string;
  notes: string | null;
  appliedAt: string | null;
  interviewAt: string | null;
  updatedAt: string;
  title: string;
  company: string;
  location: string | null;
  url: string | null;
  score: number | null;
}

export interface Profile {
  fullName: string | null;
  headline: string | null;
  location: string;
  yearsExperience: number | null;
  skills: string[];
  primaryRoles: string[];
  secondaryRoles: string[];
  primaryKeywords: string[];
  secondaryKeywords: string[];
  salaryPrimaryMin: number | null;
  salarySecondaryMin: number | null;
  currency: string;
  preferUae: boolean;
  acceptRemote: boolean;
  acceptRelocation: boolean;
  companyBoards: { greenhouse: string[]; lever: string[]; ashby: string[] };
  isPlaceholder: boolean;
}

export interface CvLine {
  text: string;
  origin: "original" | "edited" | "proposed";
}
export interface TailoredContent {
  isTestData: boolean;
  targetJob: { id: number; title: string; company: string };
  name: string;
  contact: string[];
  summary: CvLine[];
  highlightedSkills: string[];
  sections: { heading: string; lines: CvLine[] }[];
  notes: string[];
  headline?: string;
  originalHeadline?: string;
  template?: "original" | "modern" | "classic" | "compact";
}
export interface Tailored {
  id: number;
  jobId: number;
  version: number;
  status: "draft" | "final";
  content: TailoredContent;
  docxPath: string | null;
  createdAt: string;
  updatedAt: string;
  finalizedAt: string | null;
  jobTitle?: string;
  jobCompany?: string;
}

export class ApiError extends Error {}

export async function api<T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const isBin = body instanceof Blob || body instanceof ArrayBuffer;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: isBin ? headers : { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : isBin ? (body as BodyInit) : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Cannot reach the local API. Is `npm run app` running?");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const get = <T = any>(p: string) => api<T>("GET", p);
export const post = <T = any>(p: string, b?: unknown) => api<T>("POST", p, b ?? {});
export const patch = <T = any>(p: string, b: unknown) => api<T>("PATCH", p, b);
export const put = <T = any>(p: string, b: unknown) => api<T>("PUT", p, b);
export const del = <T = any>(p: string) => api<T>("DELETE", p);
