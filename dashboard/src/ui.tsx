import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Job } from "./api";

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(() => {
    setLoading(true);
    fn()
      .then((d) => (setData(d), setError(null)))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(run, [run]);
  return { data, error, loading, reload: run };
}

export function ErrorBox({ error }: { error: string | null }) {
  return error ? <div className="alert error">{error}</div> : null;
}

export function Card({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-h">
          <h3>{title}</h3>
          <div className="row">{actions}</div>
        </header>
      )}
      {children}
    </section>
  );
}

export function ScorePill({ score }: { score: number | null }) {
  if (score == null) return <span className="pill muted">unscored</span>;
  const cls = score >= 70 ? "good" : score >= 45 ? "mid" : "low";
  return <span className={`pill ${cls}`} title="Heuristic fit score, not a hiring probability">{score}</span>;
}

export const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : null);
export const fmtDateTime = (s: string | null) => (s ? new Date(s).toLocaleString() : null);

export function SalaryBadge({ job }: { job: Job }) {
  if (job.salaryKind === "advertised")
    return <span className="pill adv" title="Advertised by the employer">{job.salaryText ?? "Advertised"}</span>;
  return <span className="pill muted" title="The source did not provide a salary; none is estimated">Salary not advertised</span>;
}

export function ExternalLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  if (!href || !/^https?:\/\//i.test(href)) return <span className="muted">no link</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function labelOf(statuses: { value: string; label: string }[] | null, v: string) {
  return statuses?.find((s) => s.value === v)?.label ?? v;
}
