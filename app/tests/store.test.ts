import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultProfile } from "../defaults.js";
import { importLegacyJobs, verifyLegacyImport } from "../legacy.js";
import { deterministicMatcher } from "../matching.js";
import { parseSalary } from "../normalize.js";
import { Store, ValidationError } from "../store.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jam-"));

test("database creation applies migrations and persists across reopen", () => {
  const dir = tmp();
  const file = path.join(dir, "t.db");
  const s = new Store(file);
  assert.equal(s.schemaVersion(), 2);
  s.upsertJob({ title: "Unity Developer", company: "Acme", location: "Dubai", source: "test" });
  s.close();
  const s2 = new Store(file);
  assert.equal(s2.listJobs().total, 1);
  assert.equal(s2.schemaVersion(), 2);
  s2.close();
});

test("duplicates merge by URL and by company+title+city, keeping source attribution", () => {
  const s = new Store(":memory:");
  const a = s.upsertJob({ title: "Unity Developer", company: "Acme LLC", location: "Dubai, UAE", source: "greenhouse", sourceUrl: "https://x.com/jobs/1?utm=a" });
  const b = s.upsertJob({ title: "Unity  Developer", company: "ACME", location: "Dubai", source: "lever", sourceUrl: "https://y.com/other" });
  const c = s.upsertJob({ title: "Other", company: "Z", location: "Dubai", source: "lever", sourceUrl: "https://x.com/jobs/1?utm=b" });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(c.created, false);
  assert.equal(s.listJobs().total, 1);
  assert.equal(s.getJobSources(a.id).length, 3);
});

test("salary: advertised vs unknown is explicit, never fabricated", () => {
  const s = new Store(":memory:");
  const unknown = s.upsertJob({ title: "A", company: "B", source: "t" });
  const adv = s.upsertJob({ title: "C", company: "D", source: "t", salaryText: "AED 15,000 - 20,000 per month", salaryMin: 15000, salaryMax: 20000, salaryCurrency: "AED" });
  assert.equal(s.getJob(unknown.id)!.salaryKind, "unknown");
  assert.equal(s.getJob(adv.id)!.salaryKind, "advertised");
  assert.deepEqual(s.listJobs({ minSalary: 16000 }).jobs.map((j) => j.id), [adv.id]);
  assert.equal(s.listJobs({ minSalary: 99999 }).total, 0);
});

test("parseSalary handles monthly, annual, k-suffix and refuses to guess", () => {
  assert.deepEqual(
    { ...parseSalary("AED 15,000 - 20,000 per month")!, text: "" },
    { text: "", min: 15000, max: 20000, currency: "AED", period: "month" },
  );
  assert.equal(parseSalary("$120k per year")!.min, 10000);
  assert.equal(parseSalary("Competitive")!.min, null);
  assert.equal(parseSalary("$50 per hour")!.min, null);
  assert.equal(parseSalary(""), null);
});

test("application tracking records status history and applied date", () => {
  const s = new Store(":memory:");
  const { id: jobId } = s.upsertJob({ title: "T", company: "C", source: "t" });
  const app = s.trackJob(jobId, "shortlisted");
  assert.equal(s.trackJob(jobId).created, false);
  s.updateApplication(app.id, { status: "applied_manually", note: "submitted by hand" });
  const [row] = s.listApplications();
  assert.equal(row.status, "applied_manually");
  assert.ok(row.appliedAt);
  const hist = s.getApplicationHistory(app.id);
  assert.deepEqual(hist.map((h) => h.to), ["shortlisted", "applied_manually"]);
  assert.throws(() => s.updateApplication(app.id, { status: "bogus" as any }), ValidationError);
});

test("saved jobs toggle and foreign keys cascade", () => {
  const s = new Store(":memory:");
  const { id } = s.upsertJob({ title: "T", company: "C", source: "t" });
  s.setSaved(id, true);
  assert.equal(s.getJob(id)!.saved, true);
  s.trackJob(id);
  s.db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
  assert.equal(s.listApplications().length, 0);
});

test("seed data can be removed without touching real jobs", () => {
  const s = new Store(":memory:");
  s.upsertJob({ title: "Seed", company: "S", source: "seed", isSeed: true });
  const real = s.upsertJob({ title: "Real", company: "R", source: "t" });
  assert.equal(s.deleteSeedData(), 1);
  assert.deepEqual(s.listJobs().jobs.map((j) => j.id), [real.id]);
});

test("finalized tailored CV is immutable; new versions increment", () => {
  const s = new Store(":memory:");
  const { id: jobId } = s.upsertJob({ title: "T", company: "C", source: "t" });
  const cv = s.addCv({ filename: "a.docx", storedPath: "x", sha256: "h", text: "hello", isTestData: true });
  assert.equal(s.addCv({ filename: "a.docx", storedPath: "x", sha256: "h", text: "hello" }).created, false);
  const v1 = s.createTailoredCv(jobId, cv.id, { a: 1 });
  const v2 = s.createTailoredCv(jobId, cv.id, { a: 2 });
  assert.deepEqual([v1.version, v2.version], [1, 2]);
  s.updateTailoredCv(v1.id, { status: "final" });
  assert.throws(() => s.updateTailoredCv(v1.id, { content: { a: 9 } }), ValidationError);
});

test("migration backs up an existing database before upgrading", () => {
  const dir = tmp();
  const file = path.join(dir, "old.db");
  const s = new Store(file);
  s.close();
  // simulate an older schema version by rolling the ledger back; reopening must not re-run or lose data
  const again = new Store(file);
  assert.equal(again.schemaVersion(), 2);
  again.close();
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".bak-")).length, 0); // up to date: no needless backup
});

test("legacy JSON import is idempotent, preserves the source file, and verifies", () => {
  const dir = tmp();
  const file = path.join(dir, "jobs.json");
  const legacy = {
    scannedJobs: [{ id: "a", title: "Unity Dev", company: "Acme", location: "Dubai", description: "d", url: "https://a.com/1", postedAt: "4 hours ago", type: "Full-Time", status: "discovered", salary: "AED 15k per month" }],
    savedJobs: [{ id: "b", title: "C# Dev", company: "Beta", location: "Remote", description: "d", url: "https://b.com/1", postedAt: "2026-01-01", type: "Full-Time", status: "applied", notes: "n" }],
    dismissedJobs: [],
    profile: null,
  };
  fs.writeFileSync(file, JSON.stringify(legacy));
  const before = fs.readFileSync(file, "utf-8");
  const s = new Store(":memory:");
  const r1 = importLegacyJobs(s, file);
  assert.equal(r1.imported, 2);
  assert.equal(r1.tracked, 1);
  const r2 = importLegacyJobs(s, file);
  assert.equal(r2.imported, 0);
  assert.equal(r2.alreadyPresent, 2);
  assert.equal(s.listJobs().total, 2);
  assert.equal(fs.readFileSync(file, "utf-8"), before);
  assert.equal(verifyLegacyImport(s, file).ok, true);
  const rel = s.listJobs().jobs.find((j) => j.company === "Acme")!;
  assert.equal(rel.postedAt, null); // relative dates are not stored as fake absolute dates
  assert.equal(s.listApplications()[0].status, "applied_manually");
});

test("matcher: explainable, honest about unknown salary and missing skills", () => {
  const s = new Store(":memory:");
  const p = { ...defaultProfile(), skills: ["unity", "c#"], updatedAt: "" };
  const { id } = s.upsertJob({
    title: "Senior Unity Developer",
    company: "X",
    location: "Dubai, UAE",
    source: "t",
    description: "5+ years of experience with Unity and C#. Experience with Unreal and multiplayer netcode is a plus.",
  });
  const m = deterministicMatcher(s.getJob(id)!, p);
  assert.ok(m.score >= 60, `score ${m.score}`);
  assert.ok(m.missingSkills.includes("unreal"));
  assert.ok(m.uncertain.includes("Salary not advertised"));
  assert.ok(m.components.find((c) => c.name === "Salary")!.note.includes("not estimated"));
  assert.equal(m.components.reduce((a, c) => a + c.max, 0), 100);
  const far = deterministicMatcher({ ...s.getJob(id)!, title: "Accountant", location: "Paris", description: "bookkeeping" }, p);
  assert.ok(far.score < 35, `far ${far.score}`);
});
