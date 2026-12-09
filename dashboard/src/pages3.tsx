import { useState } from "react";
import { get, patch, post } from "./api";
import { Card, Empty, ErrorBox, ExternalLink, fmtDate, useAsync } from "./ui";

interface Contacts {
  contacts: { kind: "email" | "phone" | "url"; value: string; note: string | null }[];
  links: { label: string; url: string }[];
  drafts: { channel: string; subject?: string; body: string }[];
  outreach: Outreach[];
  note: string;
}
export interface Outreach {
  id: number;
  jobId: number;
  title: string;
  company: string;
  channel: string;
  target: string | null;
  subject: string | null;
  body: string;
  status: "draft" | "contacted" | "replied" | "closed";
  contactedAt: string | null;
  followUpAt: string | null;
  followUpDue: boolean;
}

const mailto = (to: string, subject: string | null, body: string) =>
  `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject ?? "")}&body=${encodeURIComponent(body)}`;

/** Contact card on the job page. Drafts only: you open your own mail/LinkedIn/WhatsApp and send there. */
export function ContactsCard({ jobId }: { jobId: number }) {
  const c = useAsync(() => get<Contacts>(`/api/jobs/${jobId}/contacts`), [jobId]);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (c.error) return <Card title="Contacts and outreach"><ErrorBox error={c.error} /></Card>;
  if (!c.data) return <Card title="Contacts and outreach">Loading…</Card>;
  const d = c.data;
  const email = d.contacts.find((x) => x.kind === "email")?.value ?? "";
  const phone = d.contacts.find((x) => x.kind === "phone")?.value;

  async function save(channel: string, subject: string | undefined, body: string) {
    setErr(null);
    try {
      await post(`/api/jobs/${jobId}/outreach`, { channel, subject, body, target: channel === "email" ? email : channel === "whatsapp" ? phone : undefined });
      setMsg("Saved to Outreach as a draft (not sent).");
      c.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <Card title="Contacts and outreach">
      <p className="muted small">{d.note}</p>
      <ErrorBox error={err} />
      {msg && <div className="alert info small">{msg}</div>}
      <h4>Published in the posting</h4>
      {d.contacts.length === 0 ? (
        <Empty>No email or phone was published in this posting. Use the apply link, or the manual search links below.</Empty>
      ) : (
        <ul className="plain small">
          {d.contacts.map((x) => (
            <li key={x.kind + x.value} className="between">
              <span><strong>{x.value}</strong> <span className="muted">— {x.note}</span></span>
              {x.kind === "phone" && <a href={`https://wa.me/${x.value.replace(/\D/g, "")}`} target="_blank" rel="noopener noreferrer">Open WhatsApp ↗</a>}
            </li>
          ))}
        </ul>
      )}
      <h4>Find the right person yourself (opens in a new tab)</h4>
      <ul className="plain small">{d.links.map((l) => <li key={l.url}><ExternalLink href={l.url}>{l.label} ↗</ExternalLink></li>)}</ul>
      <h4>Message drafts (edit, then send yourself)</h4>
      {d.drafts.map((x) => {
        const body = edit[x.channel] ?? x.body;
        return (
          <div key={x.channel} className="draft">
            <div className="between"><strong>{x.channel}</strong><span className="pill warn">DRAFT — not sent</span></div>
            {x.subject && <div className="muted small">Subject: {x.subject}</div>}
            <textarea rows={5} value={body} onChange={(e) => setEdit({ ...edit, [x.channel]: e.target.value })} />
            <div className="row wrap">
              <button onClick={() => navigator.clipboard?.writeText(body)}>Copy</button>
              {x.channel === "email" && email && <a className="btn" href={mailto(email, x.subject ?? null, body)}>Open in my email app</a>}
              {x.channel === "whatsapp" && phone && <a className="btn" href={`https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(body)}`} target="_blank" rel="noopener noreferrer">Open in WhatsApp</a>}
              <button onClick={() => save(x.channel, x.subject, body)}>Save to Outreach</button>
            </div>
          </div>
        );
      })}
    </Card>
  );
}

export function OutreachPage({ go }: { go: (h: string) => void }) {
  const o = useAsync(() => get<Outreach[]>("/api/outreach"));
  const [err, setErr] = useState<string | null>(null);
  const upd = async (id: number, body: object) => {
    try {
      await patch(`/api/outreach/${id}`, body);
      setErr(null);
      o.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };
  const due = (o.data ?? []).filter((x) => x.followUpDue);
  return (
    <>
      <h1>Outreach</h1>
      <p className="muted">Your saved message drafts and who you have contacted. This app never sends anything — you send from your own email, LinkedIn or WhatsApp, then mark it “Contacted” here.</p>
      <ErrorBox error={err ?? o.error} />
      {due.length > 0 && <div className="alert warn">{due.length} follow-up(s) due: {due.map((x) => `${x.company} (${x.title})`).join(", ")}</div>}
      {o.data?.length === 0 && <Empty>No outreach yet. Open a job and use “Save to Outreach” on a draft.</Empty>}
      <div className="jobs">
        {o.data?.map((x) => (
          <article key={x.id} className={`job col ${x.followUpDue ? "unread" : ""}`}>
            <div className="between wrap">
              <div>
                <h3><a href={`#/job/${x.jobId}`} onClick={(e) => (e.preventDefault(), go(`#/job/${x.jobId}`))}>{x.title} — {x.company}</a></h3>
                <div className="muted small">{x.channel}{x.target ? ` → ${x.target}` : ""}{x.contactedAt ? ` · contacted ${fmtDate(x.contactedAt)}` : ""}{x.followUpAt && x.status === "contacted" ? ` · follow up ${fmtDate(x.followUpAt)}` : ""}</div>
              </div>
              <div className="row wrap">
                <span className={`pill ${x.status === "replied" ? "good" : x.status === "contacted" ? "info" : "warn"}`}>{x.status === "draft" ? "DRAFT — not sent" : x.status}</span>
                <select value={x.status} onChange={(e) => upd(x.id, { status: e.target.value })}>
                  <option value="draft">Draft</option><option value="contacted">Contacted (I sent it)</option><option value="replied">Replied</option><option value="closed">Closed</option>
                </select>
              </div>
            </div>
            <pre className="desc small">{x.body}</pre>
            <div className="row wrap"><button onClick={() => navigator.clipboard?.writeText(x.body)}>Copy</button></div>
          </article>
        ))}
      </div>
    </>
  );
}
