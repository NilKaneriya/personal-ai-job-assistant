/**
 * Safe, repeatable import of the legacy JSON store (data/jobs.json) into SQLite.
 *
 *  - READ-ONLY on the legacy file: it is never modified or deleted (retire it only after verifying).
 *  - Idempotent: a legacy_imports ledger plus the jobs dedup keys make re-running a no-op.
 *  - A backup copy of jobs.json is written next to it (jobs.json.pre-sqlite-<hash>.bak) the first time.
 *  - verifyLegacyImport() cross-checks counts so you can confirm before retiring the old format.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import type { Job, ResumeProfile } from "../types.js";
import type { ApplicationStatus } from "./schema.js";
import { dedupKey, type Store } from "./store.js";
import { parseSalary } from "./normalize.js";

interface LegacyDb {
  scannedJobs?: Job[];
  savedJobs?: Job[];
  dismissedJobs?: Job[];
  profile?: ResumeProfile | null;
}

const STATUS_MAP: Record<string, ApplicationStatus> = {
  discovered: "discovered",
  review: "reviewed",
  applied: "applied_manually",
  interviewing: "interview",
  offered: "offer",
  rejected: "rejected",
  dismissed: "archived",
};

export interface ImportReport {
  found: number;
  imported: number;
  alreadyPresent: number;
  tracked: number;
  backupPath: string | null;
}

export function readLegacy(file: string): LegacyDb | null {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf-8")) as LegacyDb;
}

const legacyKey = (j: Job) => `${j.id}|${dedupKey({ title: j.title, company: j.company, location: j.location })}`;

export function importLegacyJobs(store: Store, file: string): ImportReport {
  const legacy = readLegacy(file);
  if (!legacy) return { found: 0, imported: 0, alreadyPresent: 0, tracked: 0, backupPath: null };

  const raw = fs.readFileSync(file);
  const hash = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 10);
  const backupPath = `${file}.pre-sqlite-${hash}.bak`;
  if (!fs.existsSync(backupPath)) fs.copyFileSync(file, backupPath);

  const groups: [Job[] | undefined, string][] = [
    [legacy.scannedJobs, "scanned"],
    [legacy.savedJobs, "saved"],
    [legacy.dismissedJobs, "dismissed"],
  ];
  const report: ImportReport = { found: 0, imported: 0, alreadyPresent: 0, tracked: 0, backupPath };

  store.tx(() => {
    for (const [jobs, origin] of groups) {
      for (const j of jobs ?? []) {
        report.found++;
        const key = legacyKey(j);
        if (store.legacyImported(key)) {
          report.alreadyPresent++;
          continue;
        }
        const sal = parseSalary(j.salary);
        const posted = j.postedAt && !Number.isNaN(Date.parse(j.postedAt)) ? new Date(j.postedAt).toISOString() : null;
        const { id, created } = store.upsertJob({
          title: j.title,
          company: j.company,
          location: j.location && j.location !== "Not specified" ? j.location : null,
          salaryText: sal?.text ?? null,
          salaryMin: sal?.min ?? null,
          salaryMax: sal?.max ?? null,
          salaryCurrency: sal?.currency ?? null,
          salaryPeriod: sal?.period ?? null,
          description: j.description || null,
          source: j.sourceTag ?? "legacy",
          sourceUrl: j.url,
          applyUrl: j.url,
          postedAt: posted,
          employmentType: j.type,
          isRemote: j.isRemote ?? null,
        });
        if (created) report.imported++;
        else report.alreadyPresent++;
        store.recordLegacy(key, id, origin);
        // Saved/applied/dismissed legacy jobs carry user triage decisions: preserve them.
        if (origin === "saved" || origin === "dismissed") {
          const status = STATUS_MAP[j.status] ?? (origin === "dismissed" ? "archived" : "reviewed");
          const app = store.trackJob(id, status, "Imported from legacy jobs.json");
          if (app.created) report.tracked++;
          if (origin === "saved") store.setSaved(id, true);
          if (j.notes || j.appliedDate) store.updateApplication(app.id, { notes: j.notes ?? null, appliedAt: j.appliedDate ?? null });
        }
      }
    }
  });
  return report;
}

/** Compare legacy counts with what is in SQLite. ok=true means every legacy job is accounted for. */
export function verifyLegacyImport(store: Store, file: string) {
  const legacy = readLegacy(file);
  if (!legacy) return { ok: true, legacyTotal: 0, ledgered: 0, missing: [] as string[] };
  const all = [...(legacy.scannedJobs ?? []), ...(legacy.savedJobs ?? []), ...(legacy.dismissedJobs ?? [])];
  const missing = all.filter((j) => !store.legacyImported(legacyKey(j))).map((j) => `${j.company} - ${j.title}`);
  return { ok: missing.length === 0, legacyTotal: all.length, ledgered: all.length - missing.length, missing };
}
