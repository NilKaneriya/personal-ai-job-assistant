import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { Document, Packer, Paragraph } from "docx";
import { createApi } from "../api.js";
import { defaultProfile } from "../defaults.js";
import { locationAccepted, searchJobs } from "../discovery.js";
import { classifyEmail, GmailError, matchApplication, parseSender, syncEmails, type GmailMessage } from "../gmail.js";
import { Store } from "../store.js";
import type { RawCommunityJob } from "../../sourcing.js";

const store = new Store(":memory:");
let server: http.Server;
let base = "";
let gmailMode: "ok" | "expired" = "ok";

const GMAIL_MSGS: GmailMessage[] = [
  { id: "m1", threadId: "t1", from: "Sara Recruiter <sara@acme-games.com>", subject: "Interview invitation - Unity Developer", date: "Mon, 12 Oct 2026 10:00:00 +0400", snippet: "Hi, we would like to schedule an interview with Acme Games next week" },
  { id: "m2", threadId: "t2", from: "no-reply@greenhouse.io", subject: "Thank you for applying to Beta Corp", date: "Mon, 12 Oct 2026 11:00:00 +0400", snippet: "We have received your application" },
  { id: "m3", threadId: "t3", from: "hr@gamma.ae", subject: "Your application", date: "Tue, 13 Oct 2026 09:00:00 +0400", snippet: "Unfortunately we will not be moving forward" },
];

before(async () => {
  store.saveProfile({ ...defaultProfile(), skills: ["unity", "c#"], yearsExperience: 4 });
  server = http.createServer(
    createApi({
      store,
      gmailFetcher: async () => {
        if (gmailMode === "expired") throw new GmailError("expired_token", "Gmail token expired");
        return GMAIL_MSGS;
      },
      search: (s, o) =>
        searchJobs(s, {
          ...o,
          fetchers: {
            fake: async (): Promise<RawCommunityJob[]> => [
              { title: "Unity Developer", company: "Acme Games", location: "Dubai, UAE", description: "3+ years of experience with Unity and C#.", url: "https://acme.example/jobs/1", postedAt: "2026-10-10T00:00:00Z", type: "Full-Time", isRemote: false, source: "greenhouse", salary: "AED 16,000 - 20,000 per month" },
              { title: "Unity Developer", company: "Acme Games", location: "Dubai", description: "dup", url: "https://acme.example/jobs/1?utm=x", postedAt: "", type: "Full-Time", isRemote: false, source: "lever" },
              { title: "Unity Developer", company: "NYC Co", location: "New York, NY", description: "x", url: "https://nyc.example/1", postedAt: "", type: "Full-Time", isRemote: false, source: "lever" },
              { title: "Pastry Chef", company: "Bakery", location: "Dubai", description: "x", url: "https://b.example/1", postedAt: "", type: "Full-Time", isRemote: false, source: "lever" },
            ],
            broken: async () => {
              throw new Error("HTTP 500");
            },
          },
        }),
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> => {
  const isBuf = Buffer.isBuffer(body);
  const r = await fetch(base + path, {
    method,
    headers: isBuf ? headers : { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : isBuf ? (body as any) : JSON.stringify(body),
  });
  const ct = r.headers.get("content-type") ?? "";
  return { status: r.status, body: ct.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
};

test("search: location/role filters, dedup across sources, source errors reported", async () => {
  const r = await call("POST", "/api/jobs/search", {});
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 1); // NYC and Pastry Chef rejected, duplicate merged
  assert.equal(r.body.duplicates, 1);
  assert.match(r.body.bySource.broken.error, /HTTP 500/);
  const status = await call("GET", "/api/status");
  assert.equal(status.body.lastRuns[0].errors[0].source, "broken");
  const again = await call("POST", "/api/jobs/search", {});
  assert.equal(again.body.created, 0); // second run creates no duplicates
});

test("job list: salary filters, match explanation and attribution", async () => {
  const list = await call("GET", "/api/jobs?minSalary=15000");
  assert.equal(list.body.total, 1);
  const job = list.body.jobs[0];
  assert.equal(job.salaryKind, "advertised");
  assert.ok(job.score > 60);
  const detail = await call("GET", `/api/jobs/${job.id}`);
  assert.equal(detail.body.sources.length, 2); // greenhouse + lever attribution kept
  assert.ok(detail.body.match.explanation.components.length === 6);
  assert.deepEqual(detail.body.missingFields, []);
  assert.equal((await call("GET", "/api/jobs?minSalary=50000")).body.total, 0);
});

test("save, track, and manual status changes record history", async () => {
  const id = (await call("GET", "/api/jobs")).body.jobs[0].id;
  assert.equal((await call("POST", `/api/jobs/${id}/save`, { saved: true })).status, 200);
  assert.equal((await call("GET", "/api/jobs?savedOnly=1")).body.total, 1);
  const t = await call("POST", `/api/jobs/${id}/track`, { status: "shortlisted" });
  assert.equal(t.body.created, true);
  const p = await call("PATCH", `/api/applications/${t.body.id}`, { status: "applied_manually", note: "applied on site" });
  assert.equal(p.status, 200);
  const apps = await call("GET", "/api/applications");
  assert.equal(apps.body[0].status, "applied_manually");
  assert.ok(apps.body[0].appliedAt);
  assert.equal((await call("GET", `/api/applications/${t.body.id}/history`)).body.length, 2);
  assert.equal((await call("PATCH", `/api/applications/${t.body.id}`, { status: "nope" })).status, 400);
  assert.equal((await call("POST", `/api/jobs/999/track`, {})).status, 404);
  const ov = await call("GET", "/api/overview");
  assert.equal(ov.body.applicationsTracked, 1);
});

test("profile is editable and validated", async () => {
  const r = await call("PUT", "/api/profile", { salaryPrimaryMin: 17000, skills: ["Unity", "C#", "Shaders"], companyBoards: { greenhouse: ["good-slug", "bad slug!"], lever: [], ashby: [] } });
  assert.equal(r.status, 200);
  assert.equal(r.body.profile.salaryPrimaryMin, 17000);
  assert.deepEqual(r.body.profile.companyBoards.greenhouse, ["good-slug"]);
  assert.equal((await call("PUT", "/api/profile", { skills: "nope" })).status, 400);
});

async function makeDocx(lines: string[]): Promise<Buffer> {
  const doc = new Document({ sections: [{ children: lines.map((l) => new Paragraph(l)) }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

test("CV: upload validation, tailored draft, truthfulness guard, DOCX render, finalize", async () => {
  const bad = await call("POST", "/api/cv/upload", Buffer.from("not a docx"), { "X-Filename": "cv.docx", "Content-Type": "application/octet-stream" });
  assert.equal(bad.status, 400);
  const wrongExt = await call("POST", "/api/cv/upload", Buffer.from("x"), { "X-Filename": "cv.pdf", "Content-Type": "application/octet-stream" });
  assert.equal(wrongExt.status, 400);

  const docx = await makeDocx([
    "Test Person (SYNTHETIC TEST DATA)",
    "test@example.com",
    "Experience",
    "Unity Developer, Example Studio 2022-2026 — built gameplay systems in Unity and C#",
    "Skills",
    "Unity, C#, Git",
    "Education",
    "BSc Computer Science, Example University",
  ]);
  const up = await call("POST", "/api/cv/upload", docx, { "X-Filename": "synthetic.docx", "X-Test-Data": "1", "Content-Type": "application/octet-stream" });
  assert.equal(up.status, 200);
  const cvId = up.body.id;
  const dup = await call("POST", "/api/cv/upload", docx, { "X-Filename": "synthetic.docx", "Content-Type": "application/octet-stream" });
  assert.equal(dup.body.created, false);

  const jobId = (await call("GET", "/api/jobs")).body.jobs[0].id;
  const draft = await call("POST", `/api/jobs/${jobId}/tailor`, { cvId });
  assert.equal(draft.status, 200);
  const t = (await call("GET", `/api/tailored/${draft.body.id}`)).body;
  assert.equal(t.status, "draft");
  assert.equal(t.version, 1);
  assert.equal(t.content.isTestData, true);
  assert.ok(t.content.highlightedSkills.includes("unity"));
  assert.ok(t.content.sections.some((s: any) => s.heading === "Experience"));

  // The user tries to add a skill that is not in the CV -> rejected.
  const lie = structuredClone(t.content);
  lie.sections[0].lines.push({ text: "Led Unreal Engine and Kubernetes migrations", origin: "edited" });
  const rej = await call("PUT", `/api/tailored/${draft.body.id}`, { content: lie });
  assert.equal(rej.status, 400);
  assert.match(rej.body.error, /unreal/i);

  // Re-wording existing experience is fine and is labelled as edited.
  const ok = structuredClone(t.content);
  ok.sections[0].lines[0].text = "Built gameplay systems in Unity and C# at Example Studio (2022-2026)";
  assert.equal((await call("PUT", `/api/tailored/${draft.body.id}`, { content: ok })).status, 200);
  assert.equal((await call("GET", `/api/tailored/${draft.body.id}`)).body.content.sections[0].lines[0].origin, "edited");

  assert.equal((await call("GET", `/api/tailored/${draft.body.id}/download`)).status, 404); // not rendered yet
  assert.equal((await call("POST", `/api/tailored/${draft.body.id}/render`)).status, 200);
  const dl = await call("GET", `/api/tailored/${draft.body.id}/download`);
  assert.equal(dl.status, 200);
  assert.equal((dl.body as Buffer)[0], 0x50); // a real zip/docx
  const { extractDocxText } = await import("../cv.js");
  assert.match(await extractDocxText(dl.body as Buffer), /DRAFT/);

  assert.equal((await call("POST", `/api/tailored/${draft.body.id}/finalize`)).status, 200);
  const fin = (await call("GET", `/api/tailored/${draft.body.id}`)).body;
  assert.equal(fin.status, "final");
  assert.ok(fin.finalizedAt);
  assert.doesNotMatch(await extractDocxText((await call("GET", `/api/tailored/${draft.body.id}/download`)).body as Buffer), /DRAFT/);
  assert.equal((await call("PUT", `/api/tailored/${draft.body.id}`, { content: ok })).status, 400); // final is immutable
  assert.equal((await call("POST", `/api/jobs/${jobId}/tailor`, { cvId })).body.version, 2); // new version, v1 kept
});

test("Missing requirements can be added only after confirmation, then appear in the tailored CV", async () => {
  await call("POST", "/api/seed");
  const { jobs } = (await call("GET", "/api/jobs?q=AI%20Application")).body;
  const job = jobs[0];
  const cvId = (await call("GET", "/api/cv")).body[0].id;
  await call("POST", `/api/jobs/${job.id}/tailor`, { cvId }); // existing tailored CV so a refreshed draft is produced
  const before = (await call("GET", `/api/jobs/${job.id}`)).body.match.explanation.missingSkills as string[];
  assert.ok(before.includes("python"), "seed AI job should list python as missing");

  assert.equal((await call("POST", `/api/jobs/${job.id}/skills`, { skills: ["python"] })).status, 400); // no confirmation
  const ok = await call("POST", `/api/jobs/${job.id}/skills`, { skills: ["python"], confirm: true });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.skills.includes("python"));
  const after = (await call("GET", `/api/jobs/${job.id}`)).body.match.explanation;
  assert.ok(!after.missingSkills.includes("python"));
  const t = (await call("GET", `/api/tailored/${ok.body.tailoredId}`)).body;
  assert.ok(t.content.highlightedSkills.includes("python"));
  assert.ok(t.content.sections.some((s: any) => s.lines.some((l: any) => /Additional: .*python/.test(l.text))));
  const put = await call("PUT", `/api/tailored/${ok.body.tailoredId}`, { content: t.content });
  assert.equal(put.status, 200, JSON.stringify(put.body)); // guard accepts it
  await call("DELETE", "/api/seed");
});

test("Gmail: classification, sender parsing, matching, sync idempotence, auth errors", async () => {
  assert.equal(classifyEmail("Interview invitation", ""), "interview_invitation");
  assert.equal(classifyEmail("Thank you for applying", "we have received"), "application_acknowledgment");
  assert.equal(classifyEmail("Update", "Unfortunately we will not be moving forward"), "rejection");
  assert.deepEqual(parseSender('"Sara R" <Sara@Acme.com>'), { name: "Sara R", email: "sara@acme.com" });

  const r = await call("POST", "/api/emails/sync");
  assert.equal(r.status, 200);
  assert.equal(r.body.created, 3);
  assert.equal(r.body.matchedToApplications, 1); // Acme Games is a tracked application
  assert.equal((await call("POST", "/api/emails/sync")).body.created, 0);

  const emails = (await call("GET", "/api/emails")).body;
  assert.equal(emails.length, 3);
  const acme = emails.find((e: any) => e.gmailMessageId === "m1");
  assert.equal(acme.category, "interview_invitation");
  assert.equal(acme.jobCompany, "Acme Games");
  assert.match(acme.gmailUrl, /mail\.google\.com.*m1$/);
  assert.equal((await call("PATCH", `/api/emails/${acme.id}`, { reviewed: true })).status, 200);
  assert.equal((await call("GET", "/api/emails?needsReview=1")).body.length, 2);

  gmailMode = "expired";
  const err = await call("POST", "/api/emails/sync");
  assert.equal(err.status, 502);
  assert.match(err.body.error, /expired_token/);
  gmailMode = "ok";

  assert.equal(matchApplication(store, { id: "x", from: "a@b.com", subject: "nothing", date: "", snippet: "" }), null);
  const direct = await syncEmails(store, async () => [{ id: "m9", from: "x@y.com", subject: "Hello", date: "bad date", snippet: "hi" }]);
  assert.equal(direct.created, 1);
});

test("security: foreign host/origin rejected, unknown route 404, no internals leaked, no send endpoints", async () => {
  const r = await fetch(base + "/api/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(r.status, 403);
  const raw = await new Promise<number>((resolve) => {
    const req = http.request(base + "/api/health", { headers: { Host: "evil.example" } }, (res) => resolve(res.statusCode ?? 0));
    req.end();
  });
  assert.equal(raw, 403);
  assert.equal((await call("GET", "/api/nope")).status, 404);
  const status = JSON.stringify((await call("GET", "/api/status")).body);
  assert.doesNotMatch(status, /client_secret|refresh_token|access_token/);
  assert.equal((await call("POST", "/api/emails/send", {})).status, 404);
  const big = await call("POST", "/api/cv/upload", Buffer.alloc(6 * 1024 * 1024, 1), { "X-Filename": "big.docx", "Content-Type": "application/octet-stream" });
  assert.equal(big.status, 413);
});

test("seed data is labelled and removable; legacy endpoints behave when no file exists", async () => {
  assert.equal((await call("POST", "/api/seed")).body.created, 2);
  assert.ok((await call("GET", "/api/jobs?q=SEED")).body.jobs.every((j: any) => j.isSeed));
  assert.equal((await call("GET", "/api/jobs?includeSeed=0&q=SEED")).body.total, 0);
  assert.equal((await call("DELETE", "/api/seed")).body.deleted, 2);
  assert.equal((await call("GET", "/api/migrate/legacy/verify")).body.ok, true);
});

test("locationAccepted: UAE and unrestricted remote only", () => {
  const p = { ...defaultProfile(), updatedAt: "" };
  for (const ok of ["Dubai, UAE", "Abu Dhabi", "Remote", "Remote, Global", "Worldwide", "Remote - UAE"]) assert.equal(locationAccepted(ok, p), true, ok);
  for (const no of ["Remote - Sweden", "San Francisco, CA | Remote", "Remote-Friendly (Travel-Required) | San Francisco, CA", "London", "", "Remote (U.S.)"]) assert.equal(locationAccepted(no, p), false, no);
  assert.equal(locationAccepted("Remote", { ...p, acceptRemote: false }), false);
});
