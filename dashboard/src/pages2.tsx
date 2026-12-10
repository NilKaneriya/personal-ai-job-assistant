import { useEffect, useState } from "react";
import { api, get, patch, post, put, type Application, type Profile, type Tailored, type TailoredContent } from "./api";
import { Card, Empty, ErrorBox, ExternalLink, fmtDate, ScorePill, useAsync } from "./ui";

// ---------------- Tracker ----------------
const toLocalInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");

export function Tracker({ go }: { go: (h: string) => void }) {
  const apps = useAsync(() => get<Application[]>("/api/applications"));
  const st = useAsync(() => get<{ value: string; label: string }[]>("/api/statuses"));
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [filter, setFilter] = useState("");

  const upd = async (id: number, body: object) => {
    try {
      await patch(`/api/applications/${id}`, body);
      setErr(null);
      apps.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const shown = (apps.data ?? []).filter((a) => !filter || a.status === filter);

  return (
    <>
      <h1>Application Tracker</h1>
      <p className="muted">Status changes are manual and editable. “Applied Manually” means you submitted the application yourself — this app never submits anything.</p>
      <ErrorBox error={err ?? apps.error} />
      <div className="row wrap">
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All statuses</option>
          {st.data?.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <span className="muted small">{shown.length} application(s)</span>
      </div>
      {shown.length === 0 && <Empty>No tracked applications. Use “Add to tracker” on a job.</Empty>}
      <div className="jobs">
        {shown.map((a) => (
          <article key={a.id} className="job col">
            <div className="between wrap">
              <div>
                <h3><a href={`#/job/${a.jobId}`} onClick={(e) => (e.preventDefault(), go(`#/job/${a.jobId}`))}>{a.title}</a></h3>
                <div className="muted">{a.company} · {a.location ?? "Location not provided"}</div>
              </div>
              <div className="row wrap">
                <ScorePill score={a.score} />
                <select value={a.status} onChange={(e) => upd(a.id, { status: e.target.value })}>
                  {st.data?.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
                <ExternalLink href={a.url}>Original posting ↗</ExternalLink>
                <button onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? "Close" : "Details"}</button>
              </div>
            </div>
            <div className="muted small">
              Added {fmtDate(a.updatedAt)}{a.appliedAt && ` · Applied ${fmtDate(a.appliedAt)}`}{a.interviewAt && ` · Interview ${new Date(a.interviewAt).toLocaleString()}`}
            </div>
            {open === a.id && <TrackerDetail a={a} onSave={(b) => upd(a.id, b)} />}
          </article>
        ))}
      </div>
    </>
  );
}

function TrackerDetail({ a, onSave }: { a: Application; onSave: (b: object) => void }) {
  const hist = useAsync(() => get<any[]>(`/api/applications/${a.id}/history`), [a.id, a.status]);
  const [notes, setNotes] = useState(a.notes ?? "");
  const [applied, setApplied] = useState(toLocalInput(a.appliedAt));
  const [interview, setInterview] = useState(toLocalInput(a.interviewAt));
  const [draft, setDraft] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  const makeDraft = () =>
    setDraft(`Subject: Following up on my application for ${a.title}\n\nHello,\n\nI applied for the ${a.title} position at ${a.company} and wanted to follow up on the status of my application. I remain very interested in the role and happy to provide anything further.\n\nKind regards,\n[Your name]`);
  const saveDraft = async () => {
    try {
      await post(`/api/applications/${a.id}/drafts`, { subject: `Follow-up: ${a.title}`, body: draft });
      setMsg("Draft saved locally. It was NOT sent — copy it into your email client yourself.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="detail">
      <div className="grid two">
        <div>
          <label>Applied date<input type="datetime-local" value={applied} onChange={(e) => setApplied(e.target.value)} /></label>
          <label>Interview date<input type="datetime-local" value={interview} onChange={(e) => setInterview(e.target.value)} /></label>
          <label>Notes<textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
          <button className="primary" onClick={() => onSave({ notes, appliedAt: applied || null, interviewAt: interview || null })}>Save details</button>
        </div>
        <div>
          <h4>Status history</h4>
          <ul className="plain small">{hist.data?.map((h, i) => <li key={i}>{new Date(h.changedAt).toLocaleString()} — {h.from ?? "—"} → <strong>{h.to}</strong>{h.note ? ` (${h.note})` : ""}</li>)}</ul>
          <h4>Draft follow-up (never sent automatically)</h4>
          {!draft ? <button onClick={makeDraft}>Create draft text</button> : (
            <>
              <textarea rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="row wrap">
                <button onClick={saveDraft}>Save draft</button>
                <button onClick={() => navigator.clipboard?.writeText(draft)}>Copy</button>
                <span className="pill warn">DRAFT — not sent</span>
              </div>
            </>
          )}
          {msg && <div className="alert info small">{msg}</div>}
        </div>
      </div>
    </div>
  );
}

// ---------------- CV & documents ----------------
export function CvPage({ tailoredId, go }: { tailoredId?: number; go: (h: string) => void }) {
  const cvs = useAsync(() => get<any[]>("/api/cv"));
  const tailored = useAsync(() => get<Tailored[]>("/api/tailored"));
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [isTest, setIsTest] = useState(false);
  const [viewText, setViewText] = useState<{ filename: string; text: string } | null>(null);

  async function upload(f: File | undefined) {
    if (!f) return;
    setErr(null);
    setMsg(null);
    try {
      const r = await api("POST", "/api/cv/upload", await f.arrayBuffer(), { "X-Filename": encodeURIComponent(f.name), "Content-Type": "application/octet-stream", ...(isTest ? { "X-Test-Data": "1" } : {}) });
      setMsg(r.created ? "CV uploaded. Your original file is stored unchanged." : "This exact file was already uploaded.");
      cvs.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <h1>CV and Documents</h1>
      <ErrorBox error={err ?? cvs.error} />
      {msg && <div className="alert info">{msg}</div>}
      <div className="grid two">
        <Card title="Original CVs">
          <p className="muted small">DOCX only (PDF input is not implemented). Max 5 MB. Originals are never modified.</p>
          <input type="file" accept=".docx" onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
          <label className="check"><input type="checkbox" checked={isTest} onChange={(e) => setIsTest(e.target.checked)} /> Mark as synthetic test data</label>
          {cvs.data?.length === 0 && <Empty>No CV uploaded yet.</Empty>}
          <ul className="plain">
            {cvs.data?.map((c) => (
              <li key={c.id} className="between">
                <span>{c.filename} {c.isTestData && <span className="pill warn">TEST DATA</span>} <span className="muted small">{fmtDate(c.createdAt)} · {c.chars} chars</span></span>
                <button onClick={async () => setViewText(await get(`/api/cv/${c.id}/text`))}>View extracted text</button>
              </li>
            ))}
          </ul>
          {viewText && <><h4>{viewText.filename}</h4><pre className="desc">{viewText.text}</pre></>}
        </Card>
        <Card title="Tailored versions">
          {tailored.data?.length === 0 && <Empty>None yet. Open a job and choose “Generate draft”.</Empty>}
          <ul className="plain">
            {tailored.data?.map((t) => (
              <li key={t.id} className="between">
                <a href={`#/cv/${t.id}`} onClick={(e) => (e.preventDefault(), go(`#/cv/${t.id}`))}>{t.jobTitle} — {t.jobCompany} (v{t.version})</a>
                <span className={`pill ${t.status === "final" ? "good" : "warn"}`}>{t.status === "final" ? "Final" : "Draft"}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      {tailoredId && <TailoredEditor id={tailoredId} onChange={tailored.reload} />}
    </>
  );
}

function TailoredEditor({ id, onChange }: { id: number; onChange: () => void }) {
  const t = useAsync(() => get<Tailored>(`/api/tailored/${id}`), [id]);
  const [c, setC] = useState<TailoredContent | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rendered, setRendered] = useState(false);
  useEffect(() => { if (t.data) { setC(structuredClone(t.data.content)); setRendered(!!t.data.docxPath); } }, [t.data]);
  const tpls = useAsync(() => get<{ id: string; label: string; description: string }[]>("/api/cv/templates"));
  const [pv, setPv] = useState<{ html: string; fileName: string; template: string } | null>(null);
  const [pvErr, setPvErr] = useState<string | null>(null);
  useEffect(() => {
    if (!c) return;
    const h = setTimeout(() => {
      post(`/api/tailored/${id}/preview`, { content: c }).then((r) => { setPv(r); setPvErr(null); }, (e) => setPvErr(e instanceof Error ? e.message : String(e)));
    }, 400);
    return () => clearTimeout(h);
  }, [c, id]);

  if (t.error) return <ErrorBox error={t.error} />;
  if (!t.data || !c) return <p>Loading…</p>;
  const final = t.data.status === "final";
  const lines = (arr: { text: string }[]) => arr.map((l) => l.text).join("\n");
  const toLines = (s: string, prev: { text: string; origin: any }[]) =>
    s.split("\n").map((x) => x.trim()).filter(Boolean).map((text) => ({ text, origin: prev.find((p) => p.text === text)?.origin ?? "edited" }));

  const wrap = async (fn: () => Promise<string | void>) => {
    setErr(null);
    setMsg(null);
    try {
      const m = await fn();
      if (m) setMsg(m);
      t.reload();
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const save = () => put(`/api/tailored/${id}`, { content: c });

  const tpl = c.template ?? "original";
  return (
    <div className="cvlayout">
    <Card title={`Tailored CV — ${c.targetJob.title} @ ${c.targetJob.company} (v${t.data.version})`} actions={<span className={`pill ${final ? "good" : "warn"}`}>{final ? "FINAL" : "DRAFT"}</span>}>
      {c.isTestData && <div className="alert warn">Built from synthetic test data.</div>}
      <ErrorBox error={err} />
      {msg && <div className="alert info">{msg}</div>}
      <ul className="small">{c.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
      <p className="muted small">Only wording and emphasis can change. Adding a skill that is not in your original CV or profile is blocked. Review every line before using it.</p>
      <fieldset disabled={final}>
        <label>Template
          <select value={tpl} onChange={(e) => setC({ ...c, template: e.target.value as TailoredContent["template"] })}>
            {tpls.data?.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
          <span className="muted small">{tpls.data?.find((x) => x.id === tpl)?.description}</span>
        </label>
        <label>Name<input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></label>
        {c.headline !== undefined && <label>Headline (line under your name; your CV had "{c.originalHeadline}")<input value={c.headline} onChange={(e) => setC({ ...c, headline: e.target.value })} /></label>}
        <label>Contact lines<textarea rows={2} value={c.contact.join("\n")} onChange={(e) => setC({ ...c, contact: e.target.value.split("\n") })} /></label>
        <label>Proposed summary (generated from your profile — edit or clear)<textarea rows={2} value={lines(c.summary)} onChange={(e) => setC({ ...c, summary: toLines(e.target.value, c.summary) })} /></label>
        <label>Highlighted skills (comma separated; must exist in your CV/profile)<input value={c.highlightedSkills.join(", ")} onChange={(e) => setC({ ...c, highlightedSkills: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} /></label>
        {c.sections.map((s, i) => (
          <label key={i}>{s.heading} <span className="muted small">({s.lines.filter((l) => l.origin !== "original").length} changed)</span>
            <textarea rows={Math.min(12, Math.max(3, s.lines.length + 1))} value={lines(s.lines)} onChange={(e) => setC({ ...c, sections: c.sections.map((x, j) => (j === i ? { ...x, lines: toLines(e.target.value, x.lines) } : x)) })} />
          </label>
        ))}
      </fieldset>
      <div className="row wrap">
        {!final && <button onClick={() => wrap(async () => { await save(); return "Draft saved."; })}>Save edits</button>}
        <button className="primary" onClick={() => wrap(async () => { if (!final) await save(); await post(`/api/tailored/${id}/render`); setRendered(true); return "DOCX generated."; })}>
          {final ? "Regenerate DOCX" : "Save and generate DOCX"}
        </button>
        {rendered && <a className="btn" href={`/api/tailored/${id}/download`}>Download {pv?.fileName ?? "DOCX"}</a>}
        {!final && <button onClick={() => { if (confirm("Finalize this version? It can no longer be edited (you can create a new version).")) wrap(async () => { await save(); await post(`/api/tailored/${id}/finalize`); setRendered(true); return "Finalized."; }); }}>Mark as final</button>}
      </div>
    </Card>
    <Card title="Live preview" actions={<span className="muted small">{pv?.fileName}</span>}>
      <ErrorBox error={pvErr} />
      {!pv && !pvErr && <p className="muted">Building preview…</p>}
      {pv && <iframe className="cvpreview" title="CV preview" sandbox="" srcDoc={`<!doctype html><meta charset="utf-8"><style>${PREVIEW_CSS}</style><body class="tpl-${pv.template}"><div class="paper">${pv.html}</div></body>`} />}
      <p className="muted small">Preview is generated from the exact DOCX that will be downloaded. It updates as you edit; fonts in Word may differ slightly.</p>
    </Card>
    </div>
  );
}

const PREVIEW_CSS = `
body{margin:0;background:#e9ecf1;padding:16px;font-family:Calibri,Arial,sans-serif;color:#111}
.paper{background:#fff;max-width:794px;min-height:1000px;margin:0 auto;padding:44px 52px;box-shadow:0 1px 6px rgba(0,0,0,.25);font-size:13px;line-height:1.4}
.paper p{margin:0 0 4px}.paper img{max-width:100%}
.paper h1{font-size:28px;margin:0 0 4px}.paper h2{font-size:14px;margin:18px 0 6px;text-transform:uppercase;letter-spacing:.04em}
.paper table{border-collapse:collapse;width:100%}.paper td{vertical-align:top;padding:2px 6px}
.tpl-modern .paper h1,.tpl-modern .paper h2{color:#1f4e79}.tpl-modern .paper h2{border-bottom:1.5px solid #1f4e79;padding-bottom:2px}
.tpl-classic .paper{font-family:"Times New Roman",serif;font-size:14px}.tpl-classic .paper h1{text-align:center;font-size:26px}.tpl-classic .paper h2{border-bottom:1px solid #000;padding-bottom:2px}
.tpl-classic .paper p:nth-of-type(-n+3){text-align:center}
.tpl-compact .paper{font-family:Arial,sans-serif;font-size:12px}.tpl-compact .paper h1{font-size:20px}.tpl-compact .paper h2{font-size:12px}
`;

// ---------------- Emails ----------------
export function Emails({ go }: { go: (h: string) => void }) {
  const em = useAsync(() => get<any[]>("/api/emails"));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const label: Record<string, string> = { interview_invitation: "Interview", application_acknowledgment: "Acknowledgment", rejection: "Rejection", recruiter_outreach: "Recruiter", other_job_related: "Job-related" };

  async function sync() {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const r = await post("/api/emails/sync");
      setMsg(`Fetched ${r.fetched} message(s): ${r.created} new, ${r.matchedToApplications} matched to a tracked application.`);
      em.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Recruiter Emails</h1>
      <div className="alert info">Read-only Gmail access (gmail.readonly). Only sender, subject, date and a short snippet are kept, with a link to the original. This page has no send, reply or delete actions.</div>
      <div className="row wrap"><button className="primary" onClick={sync} disabled={busy}>{busy ? "Syncing…" : "Sync from Gmail"}</button></div>
      <ErrorBox error={err ?? em.error} />
      {msg && <div className="alert info">{msg}</div>}
      {em.data?.length === 0 && <Empty>No emails stored yet. Click “Sync from Gmail”.</Empty>}
      <div className="jobs">
        {em.data?.map((e) => (
          <article key={e.id} className={`job col ${e.needsReview ? "unread" : ""}`}>
            <div className="between wrap">
              <strong>{e.subject || "(no subject)"}</strong>
              <span className="row"><span className="pill info">{label[e.category] ?? e.category}</span>{e.needsReview && <span className="pill warn">Needs review</span>}</span>
            </div>
            <div className="muted small">{e.from} · {e.receivedAt ? new Date(e.receivedAt).toLocaleString() : "date unknown"}</div>
            <div>{e.summary}</div>
            <div className="muted small">“{e.snippet}”</div>
            <div className="row wrap">
              <ExternalLink href={e.gmailUrl}>Open original in Gmail ↗</ExternalLink>
              {e.applicationId && <a href="#/tracker" onClick={(ev) => (ev.preventDefault(), go("#/tracker"))}>Application: {e.jobTitle} @ {e.jobCompany}</a>}
              <button onClick={async () => { await patch(`/api/emails/${e.id}`, { reviewed: e.needsReview }); em.reload(); }}>{e.needsReview ? "Mark reviewed" : "Mark unreviewed"}</button>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

// ---------------- Settings ----------------
const lines = (a: string[]) => a.join("\n");
const parse = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

function PortalSignIn() {
  const st = useAsync(() => get<{ browser: string | null; profileDir: string; portals: { key: string; label: string; signedInAt: string | null }[] }>("/api/browser"));
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); st.reload(); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } };
  return (
    <Card title="Job portal sign-in (one time)">
      <p className="muted small">
        Sign in once in the app's own browser window; the session is kept in a local profile, so Apply never asks you to sign in again.
        No password is stored or read by this app, and nothing is ever submitted for you.
      </p>
      {!st.data?.browser && st.data && <div className="alert warn">Chrome/Edge not found. Set JOB_ASSISTANT_BROWSER in .env.</div>}
      {msg && <div className="alert info">{msg}</div>}
      <ul className="plain">
        {st.data?.portals.map((p) => (
          <li key={p.key} className="between">
            <span>{p.label} {p.signedInAt ? <span className="pill good">signed in {new Date(p.signedInAt).toLocaleDateString()}</span> : <span className="pill muted">not signed in</span>}</span>
            <span className="row">
              <button onClick={() => run(() => post("/api/browser/open", { portal: p.key }))}>{p.signedInAt ? "Open" : "Sign in"}</button>
              <button onClick={() => run(() => post("/api/browser/signed-in", { portal: p.key, signedIn: !p.signedInAt }))}>{p.signedInAt ? "Sign out mark" : "I'm signed in"}</button>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Settings() {
  const pr = useAsync(() => get<{ profile: Profile; saved: boolean }>("/api/profile"));
  const [p, setP] = useState<Profile | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (pr.data) setP(structuredClone(pr.data.profile)); }, [pr.data]);
  if (pr.error) return <ErrorBox error={pr.error} />;
  if (!p) return <p>Loading…</p>;

  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP({ ...p, [k]: v });
  async function save() {
    setErr(null);
    setMsg(null);
    try {
      const r = await put("/api/profile", p);
      setMsg(`Saved. Re-scored ${r.rescored} job(s) with the new settings.`);
      pr.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }
  const num = (v: string) => (v === "" ? null : Number(v.replace(/\D/g, "")));

  return (
    <>
      <h1>Search Settings</h1>
      {!pr.data?.saved && <div className="alert info">Showing defaults from your brief. Save to store them in the database.</div>}
      <ErrorBox error={err} />
      {msg && <div className="alert info">{msg}</div>}
      <PortalSignIn />
      <div className="grid two">
        <Card title="Profile">
          <label>Name<input value={p.fullName ?? ""} onChange={(e) => set("fullName", e.target.value)} /></label>
          <label>Headline<input value={p.headline ?? ""} onChange={(e) => set("headline", e.target.value)} /></label>
          <label>Location<input value={p.location} onChange={(e) => set("location", e.target.value)} /></label>
          <label>Years of experience<input inputMode="numeric" value={p.yearsExperience ?? ""} onChange={(e) => set("yearsExperience", num(e.target.value))} /></label>
          <label>Skills (one per line or comma separated) — only list skills you really have<textarea rows={5} value={lines(p.skills)} onChange={(e) => set("skills", parse(e.target.value))} /></label>
          <label className="check"><input type="checkbox" checked={p.isPlaceholder} onChange={(e) => set("isPlaceholder", e.target.checked)} /> This profile is placeholder/test data</label>
        </Card>
        <Card title="What to search for">
          <label>Primary roles<textarea rows={4} value={lines(p.primaryRoles)} onChange={(e) => set("primaryRoles", parse(e.target.value))} /></label>
          <label>Secondary roles<textarea rows={3} value={lines(p.secondaryRoles)} onChange={(e) => set("secondaryRoles", parse(e.target.value))} /></label>
          <label>Primary keywords<textarea rows={2} value={lines(p.primaryKeywords)} onChange={(e) => set("primaryKeywords", parse(e.target.value))} /></label>
          <label>Secondary keywords<textarea rows={2} value={lines(p.secondaryKeywords)} onChange={(e) => set("secondaryKeywords", parse(e.target.value))} /></label>
        </Card>
        <Card title="Salary and location">
          <label>Currency<input value={p.currency} maxLength={3} onChange={(e) => set("currency", e.target.value.toUpperCase())} /></label>
          <label>Primary target (per month)<input inputMode="numeric" value={p.salaryPrimaryMin ?? ""} onChange={(e) => set("salaryPrimaryMin", num(e.target.value))} /></label>
          <label>Secondary (AI roles) target (per month)<input inputMode="numeric" value={p.salarySecondaryMin ?? ""} onChange={(e) => set("salarySecondaryMin", num(e.target.value))} /></label>
          <label className="check"><input type="checkbox" checked={p.preferUae} onChange={(e) => set("preferUae", e.target.checked)} /> Prioritize UAE</label>
          <label className="check"><input type="checkbox" checked={p.acceptRemote} onChange={(e) => set("acceptRemote", e.target.checked)} /> Accept unrestricted remote roles</label>
          <label className="check"><input type="checkbox" checked={p.acceptRelocation} onChange={(e) => set("acceptRelocation", e.target.checked)} /> Open to relocation</label>
        </Card>
        <Card title="Company career boards">
          <p className="muted small">Extra public ATS board slugs to query (e.g. the part after boards.greenhouse.io/). Salary is only shown when a posting advertises it.</p>
          {(["greenhouse", "lever", "ashby"] as const).map((k) => (
            <label key={k}>{k}<textarea rows={2} value={lines(p.companyBoards[k])} onChange={(e) => set("companyBoards", { ...p.companyBoards, [k]: parse(e.target.value) })} /></label>
          ))}
        </Card>
      </div>
      <button className="primary" onClick={save}>Save settings</button>
    </>
  );
}

// ---------------- System status ----------------
export function SystemStatus() {
  const s = useAsync(() => get("/api/status"));
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<any>, f: (r: any) => string) => {
    setErr(null);
    setMsg(null);
    try {
      setMsg(f(await fn()));
      s.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const d = s.data;
  return (
    <>
      <h1>System Status</h1>
      <ErrorBox error={s.error ?? err} />
      {msg && <div className="alert info">{msg}</div>}
      {d && (
        <div className="grid two">
          <Card title="Application">
            <dl className="facts">
              <dt>Database</dt><dd>{d.database.file} (schema v{d.database.schemaVersion})</dd>
              <dt>Node</dt><dd>{d.node}</dd>
              <dt>AI provider</dt><dd>{d.aiProvider}</dd>
              <dt>Sources</dt><dd>{d.sources.join(", ")}</dd>
            </dl>
            <ul className="small">{d.safety.map((x: string) => <li key={x}>{x}</li>)}</ul>
          </Card>
          <Card title="Gmail (read-only)" actions={<button onClick={() => run(() => post("/api/emails/check"), () => "Gmail credentials are valid (gmail.readonly).")}>Test connection</button>}>
            <dl className="facts">
              <dt>Python .venv</dt><dd>{d.gmail.venv ? "found" : <span className="bad">missing</span>}</dd>
              <dt>Helper script</dt><dd>{d.gmail.script ? "found" : <span className="bad">missing</span>}</dd>
              <dt>credentials.json</dt><dd>{d.gmail.credentialsFile ? "present" : <span className="bad">missing</span>}</dd>
              <dt>token.json</dt><dd>{d.gmail.tokenFile ? "present" : <span className="bad">missing</span>}</dd>
              <dt>Scope</dt><dd>{d.gmail.scope}</dd>
            </dl>
            <p className="muted small">File contents are never read into this page or logged.</p>
          </Card>
          <Card title="Legacy data (jobs.json)">
            {d.legacyJsonPresent ? (
              <>
                <p className="small">The original MCP JSON store was found. Import is repeatable and never modifies or deletes it.</p>
                <div className="row wrap">
                  <button onClick={() => run(() => post("/api/migrate/legacy"), (r) => `Imported ${r.imported}, already present ${r.alreadyPresent}, tracked ${r.tracked}.`)}>Import into SQLite</button>
                  <button onClick={() => run(() => get("/api/migrate/legacy/verify"), (r) => (r.ok ? `Verified: all ${r.legacyTotal} legacy job(s) are in SQLite.` : `Missing ${r.missing.length} job(s).`))}>Verify import</button>
                </div>
              </>
            ) : <Empty>No legacy jobs.json found — nothing to migrate.</Empty>}
          </Card>
          <Card title="Recent search runs">
            {d.lastRuns.length === 0 && <Empty>No searches run yet.</Empty>}
            {d.lastRuns.map((r: any) => (
              <div key={r.id} className="small">
                <strong>{new Date(r.startedAt).toLocaleString()}</strong>: {r.fetched} fetched, {r.created} new, {r.duplicates} duplicates
                {r.errors.map((e: any, i: number) => <div key={i} className="bad">⚠ {e.source}: {e.message}</div>)}
              </div>
            ))}
          </Card>
        </div>
      )}
    </>
  );
}
