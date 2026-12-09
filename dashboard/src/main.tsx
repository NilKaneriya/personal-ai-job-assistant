import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { JobDetail, JobList, Overview } from "./pages1";
import { OutreachPage } from "./pages3";
import { CvPage, Emails, Settings, SystemStatus, Tracker } from "./pages2";
import "./styles.css";

const NAV: [string, string][] = [
  ["#/", "Overview"],
  ["#/discover", "Discover Jobs"],
  ["#/saved", "Saved Jobs"],
  ["#/tracker", "Application Tracker"],
  ["#/cv", "CV and Documents"],
  ["#/outreach", "Outreach"],
  ["#/emails", "Recruiter Emails"],
  ["#/settings", "Search Settings"],
  ["#/status", "System Status"],
];

function useHash() {
  const [h, setH] = useState(location.hash || "#/");
  useEffect(() => {
    const f = () => setH(location.hash || "#/");
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return h;
}

function App() {
  const hash = useHash();
  const go = (h: string) => {
    location.hash = h;
    scrollTo(0, 0);
  };
  const [, a, b] = hash.split("/");
  let page;
  if (a === "job" && b) page = <JobDetail id={Number(b)} go={go} />;
  else if (a === "cv") page = <CvPage key={b ?? "list"} tailoredId={b ? Number(b) : undefined} go={go} />;
  else if (a === "discover") page = <JobList go={go} />;
  else if (a === "saved") page = <JobList savedOnly go={go} />;
  else if (a === "tracker") page = <Tracker go={go} />;
  else if (a === "outreach") page = <OutreachPage go={go} />;
  else if (a === "emails") page = <Emails go={go} />;
  else if (a === "settings") page = <Settings />;
  else if (a === "status") page = <SystemStatus />;
  else page = <Overview go={go} />;

  const active = NAV.find(([h]) => h !== "#/" && hash.startsWith(h))?.[0] ?? (a === "job" ? "#/discover" : "#/");
  return (
    <div className="shell">
      <nav className="side">
        <div className="brand">Job Assistant<span>local · private</span></div>
        {NAV.map(([h, l]) => (
          <a key={h} href={h} className={h === active ? "active" : ""}>{l}</a>
        ))}
      </nav>
      <main className="main">{page}</main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
