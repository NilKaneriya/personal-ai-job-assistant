import type { Profile } from "./store.js";

/**
 * The user's initial search configuration (from the project brief). Fully editable in the app.
 * Skills are intentionally EMPTY: they come from the user's own CV/profile, never invented.
 */
export function defaultProfile(): Omit<Profile, "updatedAt"> {
  return {
    fullName: null,
    headline: null,
    location: "Dubai, UAE",
    yearsExperience: 4,
    skills: [],
    primaryRoles: ["Unity Developer", "Senior Unity Developer", "Gameplay Programmer", "Game Developer", "C# Developer"],
    secondaryRoles: ["AI Application Developer", "AI Engineer", "Applied AI Engineer", "Machine Learning Engineer"],
    primaryKeywords: ["unity", "gameplay", "game developer", "c#", "real-time 3d", "xr", "unreal"],
    secondaryKeywords: ["ai", "machine learning", "llm", "python", "applied ai"],
    salaryPrimaryMin: 15000,
    salarySecondaryMin: 10000,
    currency: "AED",
    preferUae: true,
    acceptRemote: true,
    acceptRelocation: false,
    // Public ATS boards verified (2026-10-19) to list UAE-based roles. Editable in Search Settings.
    companyBoards: { greenhouse: ["bybit", "binance", "tamara", "careem", "okx"], lever: ["crypto", "binance"], ashby: ["ziina", "thndr"] },
    isPlaceholder: false,
  };
}

/** Clearly labelled development-only fixtures. Removable with DELETE /api/seed without touching real data. */
export const SEED_JOBS = [
  {
    title: "[SEED] Senior Unity Developer",
    company: "Example Studio (seed data)",
    location: "Dubai, UAE",
    salaryText: "AED 18,000 - 22,000 per month",
    description: "SEED/TEST DATA. 4+ years of experience with Unity and C#. Gameplay systems, shaders, multiplayer netcode, mobile optimization and profiling.",
    source: "seed",
    sourceUrl: "https://example.com/seed/unity-dev",
    employmentType: "Full-Time",
  },
  {
    title: "[SEED] AI Application Developer",
    company: "Example AI (seed data)",
    location: "Abu Dhabi, UAE",
    description: "SEED/TEST DATA. Build LLM-powered applications with Python, FastAPI and RAG pipelines. 3+ years of experience.",
    source: "seed",
    sourceUrl: "https://example.com/seed/ai-dev",
    employmentType: "Full-Time",
  },
];
