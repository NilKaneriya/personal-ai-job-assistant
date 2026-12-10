import { useState } from "react";
import { get, patch, post, del, type Job, type MatchResult } from "./api";
import { ContactsCard } from "./pages3";
import { Card, Empty, ErrorBox, ExternalLink, fmtDate, SalaryBadge, ScorePill, useAsync, labelOf } from "./ui";

// ---------------- Tailor + Apply ----------------
/** One-click: tailored CV on your original template, then open the application page in the signed-in app browser. */
export function ApplyButtons({ job, onChange }: { job: Job; onChange: () => void }) {
  const [busy, setBusy] = useState<"tailor" | "apply" | null>(null);
  const [res, setRes] = useState<{ tailoredId: number; applicationId: number; downloadUrl: string; applyUrl: string | null } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [template, setTemplate] = useState("original");
  const tpls = useAsync(() => get<{ id: string; label: string }[]>("/api/cv/templates"));
  async function prep(kind: "tailor" | "apply") {
    setBusy(kind);
    setMsg(null);
    try {
      const r = await post(`/api/jobs/${job.id}/apply-prep`, { final: kind === "apply", template });
      setRes(r);
      if (kind === "apply") {
        if (!r.applyUrl) throw new Error("This job has no apply link. Open the original posting.");
        await post("/api/browser/open", { url: r.applyUrl });
        setMsg("Opened in your signed-in job browser. Upload the CV below, submit there, then come back and mark it applied.");
      } else setMsg("Tailored CV ready on your original template.");
      onChange();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="row wrap">
      <select value={template} onChange={(e) => setTemplate(e.target.value)} title="CV template">{tpls.data?.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
      <button disabled={!!busy} onClick={() => prep("tailor")}>{busy === "tailor" ? "Tailoring…" : "Tailor CV"}</button>
      <button className="primary" disabled={!!busy} onClick={() => prep("apply")}>{busy === "apply" ? "Preparing…" : "Apply"}</button>
      {res && <a href={res.downloadUrl}>⬇ Tailored CV (.docx)</a>}
      {res && <a href={`#/cv/${res.tailoredId}`}>Preview &amp; edit CV</a>}
      {res && job.applicationStatus !== "applied_manually" && (
        <button onClick={async () => { await patch(`/api/applications/${res.applicationId}`, { status: "applied_manually" }); setMsg("Marked as applied in the tracker."); onChange(); }}>
          I submitted it — mark applied
        </button>
      )}
      {msg && <span className="muted small">{msg}</span>}
    </div>
  );
}

// ---------------- Requirements not in your profile ----------------
/** Lets the user add a missing requirement to their profile + CV, but only after confirming they genuinely have it. */
function MissingSkills({ jobId, skills, onDone }: { jobId: number; skills: string[]; onDone: (msg: string) => void }) {
  const [sel, setSel] = useState<string[]>([]);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!skills.length) return <span className="muted">None identified</span>;
  const toggle = (s: string) => setSel((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]));
  async function add() {
    setBusy(true);
    setErr(null);
    try {
      const r = await post(`/api/jobs/${jobId}/skills`, { skills: sel, confirm: true });
      setSel([]);
      setOk(false);
      onDone(`Added ${r.added.join(", ")} to your profile and re-scored ${r.rescored} job(s).${r.tailoredId ? " A new tailored CV draft includes them — open it from Tailored CV below." : " Use Tailor CV to include them in a CV."}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <p className="muted small">Do you actually have any of these? Tick the ones you do and they will be added to your profile and to the tailored CV&#39;s skills.</p>
      <div className="row wrap">
        {skills.map((s) => (
          <label key={s} className={`pill ${sel.includes(s) ? "good" : "low"}`} style={{ cursor: "pointer" }}>
            <input type="checkbox" checked={sel.includes(s)} onChange={() => toggle(s)} /> {s}
          </label>
        ))}
      </div>
      {sel.length > 0 && (
        <>
          <label className="small"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /> I confirm I genuinely have hands-on experience with: <strong>{sel.join(", ")}</strong>. Employers may ask about it in interviews.</label>
          <div><button className="primary" disabled={!ok || busy} onClick={add}>{busy ? "Adding…" : "Add to my profile & CV"}</button></div>
        </>
      )}
      <ErrorBox error={err} />
    </div>
  );
}

// ---------------- Overview ----------------
export function Overview({ go }: { go: (h: string) => void }) {
  const ov = useAsync(() => get("/api/overview"));
  const st = useAsync(() => get("/api/statuses"));
  const sys = useAsync(() => get("/api/status"));
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function action(fn: () => Promise<any>, label: (r: any) => string) {
    setBusy(true);
    setMsg(null);
    try {
      setMsg(label(await fn()));
      ov.reload();
      sys.reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const o = ov.data;
  return (
    <>
      <h1>Overview</h1>
      <ErrorBox error={ov.error} />
      {msg && <div className="alert info">{msg}</div>}
      {o && (
        <>
          {o.seedJobs > 0 && (
            <div className="alert warn">
              {o.seedJobs} development seed job(s) are in the database (labelled “[SEED]”).{" "}
              <button className="link" onClick={() => action(() => del("/api/seed"), (r) => `Removed ${r.deleted} seed job(s). Real data untouched.`)}>
                Remove seed data
              </button>
            </div>
          )}
          <div className="grid stats">
            <Stat label="New jobs this week" value={o.newJobsThisWeek} onClick={() => go("#/discover")} />
            <Stat label="Jobs in database" value={o.totalJobs} onClick={() => go("#/discover")} />
            <Stat label="Saved" value={o.savedJobs} onClick={() => go("#/saved")} />
            <Stat label="Shortlisted" value={o.shortlisted} onClick={() => go("#/tracker")} />
            <Stat label="Applications tracked" value={o.applicationsTracked} onClick={() => go("#/tracker")} />
            <Stat label="Emails to review" value={o.emailsNeedingReview} onClick={() => go("#/emails")} />
          </div>

          {o.totalJobs === 0 && o.seedJobs === 0 && (
            <Card title="Get started">
              <p>No jobs yet. Everything here is computed from your local database — nothing is hardcoded.</p>
              <div className="row wrap">
                <button className="primary" disabled={busy} onClick={() => go("#/discover")}>Go to Discover Jobs</button>
                {sys.data?.legacyJsonPresent && (
                  <button disabled={busy} onClick={() => action(() => post("/api/migrate/legacy"), (r) => `Imported ${r.imported} job(s) from the legacy jobs.json (${r.alreadyPresent} already present). Original file untouched.`)}>
                    Import legacy jobs.json
                  </button>
                )}
                <button disabled={busy} onClick={() => action(() => post("/api/seed"), (r) => `Added ${r.created} clearly labelled seed job(s) for development.`)}>
                  Load dev seed data
                </button>
                <button onClick={() => go("#/cv")}>Upload CV</button>
              </div>
            </Card>
          )}

          <div className="grid two">
            <Card title="Applications by status">
              {Object.keys(o.byStatus).length === 0 ? (
                <Empty>Nothing tracked yet. Add a job to the tracker from Discover or Job Details.</Empty>
              ) : (
                <ul className="plain">
                  {Object.entries(o.byStatus).map(([k, v]) => (
                    <li key={k} className="between">
                      <span>{labelOf(st.data, k)}</span>
                      <strong>{v as number}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Upcoming interviews">
              {o.upcomingInterviews.length === 0 ? (
                <Empty>No upcoming interviews recorded. Set an interview date on an application in the tracker.</Empty>
              ) : (
                <ul className="plain">
                  {o.upcomingInterviews.map((i: any) => (
                    <li key={i.applicationId} className="between">
                      <span>{i.title} — {i.company}</span>
                      <span className="muted">{new Date(i.at).toLocaleString()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          <p className="muted small">The app never applies to jobs, sends emails or messages for you. You review and submit everything manually.</p>
        </>
      )}
    </>
  );
}

function Stat({ label, value, onClick }: { label: string; value: number; onClick?: () => void }) {
  return (
    <button className="stat" onClick={onClick}>
      <span className="stat-v">{value}</span>
      <span className="stat-l">{label}</span>
    </button>
  );
}

// ---------------- Job list (Discover + Saved) ----------------
interface SearchSummary {
  fetched: number;
  accepted: number;
  created: number;
  duplicates: number;
  bySource: Record<string, { fetched: number; accepted: number; error?: string; note?: string }>;
}

export function JobList({ savedOnly, go }: { savedOnly?: boolean; go: (h: string) => void }) {
  const [q, setQ] = useState("");
  const [location, setLocation] = useState("");
  const [minSalary, setMinSalary] = useState("");
  const [knownOnly, setKnownOnly] = useState(false);
  const [days, setDays] = useState("");
  const [source, setSource] = useState("");
  const [minScore, setMinScore] = useState("");
  const [sort, setSort] = useState("score");
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<SearchSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (location) params.set("location", location);
  if (minSalary) params.set("minSalary", minSalary);
  if (knownOnly) params.set("salaryKnownOnly", "1");
  if (days) params.set("postedWithinDays", days);
  if (source) params.set("source", source);
  if (minScore) params.set("minScore", minScore);
  if (savedOnly) params.set("savedOnly", "1");
  params.set("sort", sort);
  const list = useAsync(() => get<{ total: number; jobs: Job[] }>(`/api/jobs?${params}`), [params.toString()]);
  const sys = useAsync(() => get("/api/status"));

  async function runSearch() {
    setRunning(true);
    setErr(null);
    setSummary(null);
    try {
      setSummary(await post<SearchSummary>("/api/jobs/search", { query: q || undefined }));
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }

  async function toggleSave(j: Job) {
    try {
      await post(`/api/jobs/${j.id}/save`, { saved: !j.saved });
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }
  async function track(j: Job) {
    try {
      await post(`/api/jobs/${j.id}/track`, { status: "shortlisted" });
      list.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <h1>{savedOnly ? "Saved Jobs" : "Discover Jobs"}</h1>
      <Card>
        <div className="filters">
          <input placeholder="Keyword (title, company, description)" value={q} onChange={(e) => setQ(e.target.value)} />
          <input placeholder="Location contains…" value={location} onChange={(e) => setLocation(e.target.value)} />
          <input placeholder="Min salary (AED/month)" inputMode="numeric" value={minSalary} onChange={(e) => setMinSalary(e.target.value.replace(/\D/g, ""))} />
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="">Any posting date</option>
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
          <select value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">All sources</option>
            {(sys.data?.sources ?? []).map((s: string) => <option key={s}>{s}</option>)}
          </select>
          <select value={minScore} onChange={(e) => setMinScore(e.target.value)}>
            <option value="">Any match score</option>
            <option value="45">45+ possible</option>
            <option value="70">70+ strong</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="score">Sort: best match</option>
            <option value="recent">Sort: most recent</option>
            <option value="salary">Sort: highest salary</option>
            <option value="company">Sort: company</option>
          </select>
          <label className="check"><input type="checkbox" checked={knownOnly} onChange={(e) => setKnownOnly(e.target.checked)} /> Advertised salary only</label>
        </div>
        {!savedOnly && (
          <div className="row wrap">
            <button className="primary" onClick={runSearch} disabled={running}>{running ? "Searching sources…" : "Run job search"}</button>
            <span className="muted small">Queries permitted public job-board/ATS feeds for UAE and unrestricted-remote roles. LinkedIn is not scraped — open postings manually.</span>
          </div>
        )}
      </Card>
      <ErrorBox error={err ?? list.error} />
      {summary && (
        <div className="alert info">
          Search finished: {summary.fetched} postings fetched, {summary.accepted} matched your location/role settings, {summary.created} new, {summary.duplicates} duplicates merged.
          <ul className="plain small">
            {Object.entries(summary.bySource).map(([name, s]) => (
              <li key={name}>
                <strong>{name}</strong>: {s.fetched} fetched, {s.accepted} accepted
                {s.error && <span className="bad"> — error: {s.error}</span>}
                {s.note && <span className="muted"> — {s.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="muted small">{list.data ? `${list.data.total} job(s)` : list.loading ? "Loading…" : ""}</p>
      {list.data?.jobs.length === 0 && (
        <Empty>{savedOnly ? "No saved jobs yet. Use Save on any job." : "No jobs match. Run a job search or relax the filters."}</Empty>
      )}
      <div className="jobs">
        {list.data?.jobs.map((j) => (
          <article key={j.id} className="job">
            <div className="job-main">
              <div className="between">
                <h3><a href={`#/job/${j.id}`} onClick={(e) => (e.preventDefault(), go(`#/job/${j.id}`))}>{j.title}</a></h3>
                <ScorePill score={j.score} />
              </div>
              <div className="muted">{j.company} · {j.location ?? "Location not provided"}{j.isRemote ? " · Remote" : ""}</div>
              <div className="row wrap tags">
                <SalaryBadge job={j} />
                <span className="pill muted">{j.postedAt ? `Posted ${fmtDate(j.postedAt)}` : "Posting date not provided"}</span>
                <span className="pill muted">via {j.source}</span>
                {j.isSeed && <span className="pill warn">SEED DATA</span>}
                {j.applicationStatus && <span className="pill info">Tracked: {j.applicationStatus.replace(/_/g, " ")}</span>}
              </div>
            </div>
            <div className="job-actions">
              <button onClick={() => toggleSave(j)}>{j.saved ? "★ Saved" : "☆ Save"}</button>
              <button onClick={() => track(j)} disabled={!!j.applicationStatus}>{j.applicationStatus ? "In tracker" : "Add to tracker"}</button>
              <ExternalLink href={j.applyUrl ?? j.sourceUrl}>Open posting ↗</ExternalLink>
              <ApplyButtons job={j} onChange={list.reload} />
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

// ---------------- Job details ----------------
export function JobDetail({ id, go }: { id: number; go: (h: string) => void }) {
  const d = useAsync(() => get(`/api/jobs/${id}`), [id]);
  const st = useAsync(() => get("/api/statuses"));
  const cvs = useAsync(() => get("/api/cv"));
  const [msg, setMsg] = useState<string | null>(null);
  const [cvId, setCvId] = useState("");

  const run = async (fn: () => Promise<any>, ok?: string) => {
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg(ok);
      d.reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  };

  if (d.error) return <><h1>Job</h1><ErrorBox error={d.error} /></>;
  if (!d.data) return <p>Loading…</p>;
  const { job, sources, match, application, history, tailoredCvs, missingFields } = d.data as {
    job: Job; sources: { source: string; url: string; retrievedAt: string }[]; match: { explanation: MatchResult } | null;
    application: { id: number; status: string } | null; history: any[]; tailoredCvs: any[]; missingFields: string[];
  };
  const m = match?.explanation;

  return (
    <>
      <p><a href="#/discover" onClick={(e) => (e.preventDefault(), go("#/discover"))}>← Back to jobs</a></p>
      <div className="between wrap">
        <div>
          <h1>{job.title}</h1>
          <div className="muted">{job.company} · {job.location ?? "Location not provided"} · {job.employmentType ?? "type not provided"}</div>
        </div>
        <div className="row wrap">
          <button onClick={() => run(() => post(`/api/jobs/${id}/save`, { saved: !job.saved }))}>{job.saved ? "★ Saved" : "☆ Save"}</button>
          {!application && <button onClick={() => run(() => post(`/api/jobs/${id}/track`, { status: "shortlisted" }), "Added to tracker as Shortlisted.")}>Add to tracker</button>}
          <ExternalLink href={job.applyUrl ?? job.sourceUrl}>Open original posting ↗</ExternalLink>
        </div>
      </div>
      <ApplyButtons job={{ ...job, applicationStatus: application?.status ?? null }} onChange={d.reload} />
      {msg && <div className="alert info">{msg}</div>}
      {job.isSeed && <div className="alert warn">This is clearly labelled development seed data.</div>}

      <div className="grid two">
        <Card title="Match analysis" actions={<ScorePill score={job.score} />}>
          {m ? (
            <>
              <p>{m.summary}</p>
              {m.components.map((c) => (
                <div key={c.name} className="comp">
                  <div className="between"><span>{c.name}</span><span className="muted">{c.points}/{c.max}</span></div>
                  <div className="bar"><div style={{ width: `${(c.points / c.max) * 100}%` }} /></div>
                  <div className="muted small">{c.note}</div>
                </div>
              ))}
              <h4>Skills found in the posting that match your profile</h4>
              <div className="row wrap">{m.matchedSkills.length ? m.matchedSkills.map((s) => <span key={s} className="pill good">{s}</span>) : <span className="muted">None identified</span>}</div>
              <h4>Requirements not found in your profile</h4>
              <MissingSkills jobId={id} skills={m.missingSkills} onDone={(msg) => { setMsg(msg); d.reload(); }} />
              {m.uncertain.length > 0 && (<><h4>Uncertain</h4><ul className="small">{m.uncertain.map((u) => <li key={u}>{u}</li>)}</ul></>)}
              <p className="muted small">{m.disclaimer} Matcher: {m.matcher}.</p>
            </>
          ) : <Empty>Not scored yet.</Empty>}
          <button onClick={() => run(() => post(`/api/jobs/${id}/rescore`), "Re-scored with your current profile.")}>Re-score</button>
        </Card>

        <div>
          <Card title="Posting facts">
            <dl className="facts">
              <dt>Salary</dt><dd>{job.salaryKind === "advertised" ? `${job.salaryText} (advertised)` : <span className="muted">Not advertised by the source (not estimated)</span>}</dd>
              <dt>Posted</dt><dd>{job.postedAt ? fmtDate(job.postedAt) : <span className="muted">Not provided by the source</span>}</dd>
              <dt>Discovered</dt><dd>{fmtDate(job.discoveredAt)}</dd>
              <dt>Last retrieved</dt><dd>{new Date(job.retrievedAt).toLocaleString()}</dd>
              <dt>Work arrangement</dt><dd>{job.isRemote == null ? <span className="muted">Unknown</span> : job.isRemote ? "Remote" : "On-site / hybrid"}</dd>
            </dl>
            {missingFields.length > 0 && <p className="muted small">Fields the source could not provide: {missingFields.join(", ")}.</p>}
          </Card>
          <Card title="Source attribution">
            <ul className="plain small">
              {sources.map((s) => (
                <li key={s.url + s.source}><strong>{s.source}</strong> · retrieved {new Date(s.retrievedAt).toLocaleString()}<br /><ExternalLink href={s.url}>{s.url}</ExternalLink></li>
              ))}
            </ul>
          </Card>
          {application && (
            <Card title="Application">
              <div className="between">
                <select value={application.status} onChange={(e) => run(() => patch(`/api/applications/${application.id}`, { status: e.target.value }))}>
                  {st.data?.map((s: any) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
                <a href="#/tracker" onClick={(e) => (e.preventDefault(), go("#/tracker"))}>Open tracker</a>
              </div>
              <ul className="plain small">{history.map((h, i) => <li key={i}>{new Date(h.changedAt).toLocaleString()} — {h.from ?? "—"} → {h.to}{h.note ? ` (${h.note})` : ""}</li>)}</ul>
            </Card>
          )}
          <Card title="Tailored CV">
            {cvs.data?.length ? (
              <div className="row wrap">
                <select value={cvId} onChange={(e) => setCvId(e.target.value)}>
                  <option value="">Select original CV…</option>
                  {cvs.data.map((c: any) => <option key={c.id} value={c.id}>{c.filename}{c.isTestData ? " [test data]" : ""}</option>)}
                </select>
                <button className="primary" disabled={!cvId} onClick={() => run(async () => { const r = await post(`/api/jobs/${id}/tailor`, { cvId: Number(cvId) }); go(`#/cv/${r.id}`); })}>Generate draft</button>
              </div>
            ) : <Empty>Upload your original CV first (CV and Documents).</Empty>}
            <ul className="plain small">
              {tailoredCvs.map((t) => <li key={t.id}><a href={`#/cv/${t.id}`} onClick={(e) => (e.preventDefault(), go(`#/cv/${t.id}`))}>Version {t.version}</a> — <span className={`pill ${t.status === "final" ? "good" : "warn"}`}>{t.status}</span></li>)}
            </ul>
          </Card>
        </div>
      </div>
      <ContactsCard jobId={id} />
      <Card title="Description">
        {job.description ? <pre className="desc">{job.description}</pre> : <Empty>The source did not provide a description. Open the original posting.</Empty>}
      </Card>
    </>
  );
}
