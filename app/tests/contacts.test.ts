import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createApi } from "../api.js";
import { buildDrafts, extractContacts, manualLinks } from "../contacts.js";
import { defaultProfile } from "../defaults.js";
import { Store } from "../store.js";

test("extractContacts keeps only published emails/UAE phones and drops noise", () => {
  const text = `Send your CV to HR@Acme-Games.com or WhatsApp +971 50 123 4567 / 0501234567.
    Ignore noreply@acme.com, jobs@greenhouse.io, logo@site.png, and salary 15,000 - 20,000. Call 123456 or +44 20 7946 0958.`;
  const found = extractContacts(text);
  assert.deepEqual(found.filter((f) => f.kind === "email").map((f) => f.value), ["hr@acme-games.com"]);
  assert.deepEqual(found.filter((f) => f.kind === "phone").map((f) => f.value), ["+971501234567"]); // both forms normalise & dedupe
  assert.equal(extractContacts(null).length, 0);
  assert.match(found[0].note, /HR|careers/);
});

test("drafts use only profile + matched skills and never invent facts", () => {
  const job = { id: 1, title: "Unity Developer", company: "Acme", location: "Dubai" } as any;
  const match = { matchedSkills: ["unity", "c#"] } as any;
  const d = buildDrafts(job, { ...defaultProfile(), fullName: "Test User", updatedAt: "" }, match);
  assert.deepEqual(d.map((x) => x.channel), ["email", "linkedin", "whatsapp"]);
  assert.match(d[0].body, /4\+ years of experience/);
  assert.match(d[0].body, /unity, c#/);
  const none = buildDrafts(job, null, null);
  assert.match(none[0].body, /\[Your name\]/); // placeholders, not made-up facts
  assert.equal(manualLinks(job).length, 4);
});

test("API: contacts from posting, outreach drafts are never sent, status + follow-up lifecycle", async () => {
  const store = new Store(":memory:");
  store.saveProfile({ ...defaultProfile(), fullName: "Test User" });
  const { id } = store.upsertJob({ title: "Unity Developer", company: "Acme", location: "Dubai", source: "t", description: "Apply: careers@acme.ae  +971-4-123-4567" });
  const server = http.createServer(createApi({ store }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (m: string, p: string, b?: unknown) => {
    const r = await fetch(base + p, { method: m, headers: { "Content-Type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    const c = await call("GET", `/api/jobs/${id}/contacts`);
    assert.equal(c.status, 200);
    assert.equal(c.body.contacts.length, 2);
    assert.equal(c.body.drafts.length, 3);
    assert.match(c.body.note, /Nothing is sent/);
    assert.equal((await call("GET", `/api/jobs/${id}/contacts`)).body.contacts.length, 2); // idempotent

    const o = await call("POST", `/api/jobs/${id}/outreach`, { channel: "email", target: "careers@acme.ae", subject: "Hi", body: "Draft text" });
    assert.equal(o.body.sent, false);
    assert.equal((await call("POST", `/api/jobs/${id}/outreach`, { channel: "sms", body: "x" })).status, 400);
    assert.equal((await call("POST", `/api/jobs/999/outreach`, { channel: "email", body: "x" })).status, 404);

    assert.equal((await call("PATCH", `/api/outreach/${o.body.id}`, { status: "contacted" })).status, 200);
    let list = (await call("GET", "/api/outreach")).body;
    assert.equal(list[0].status, "contacted");
    assert.ok(list[0].followUpAt); // default 7-day follow-up reminder
    assert.equal(list[0].followUpDue, false);
    await call("PATCH", `/api/outreach/${o.body.id}`, { followUpDays: 0.000001 }); // force it due
    await new Promise((r) => setTimeout(r, 120));
    list = (await call("GET", "/api/outreach")).body;
    assert.equal(list[0].followUpDue, true);
    await call("PATCH", `/api/outreach/${o.body.id}`, { status: "replied" });
    assert.equal((await call("GET", "/api/outreach")).body[0].followUpDue, false);
    assert.equal((await call("PATCH", `/api/outreach/${o.body.id}`, { status: "bogus" })).status, 400);
    assert.equal((await call("POST", `/api/outreach/send`, {})).status, 404); // no send endpoint exists
  } finally {
    server.close();
  }
});
