/**
 * Persistent sign-in for job portals WITHOUT storing any password.
 * The app launches your installed Chrome/Edge with its own dedicated profile folder (data/browser-profile).
 * You sign in to LinkedIn / Indeed / etc. once in that window; the browser keeps the session (cookies) in the
 * profile, so every later "Apply" opens in an already-signed-in browser. The app never reads the profile's
 * cookies, never types credentials and never clicks Submit — you finish each application yourself.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./cv.js";
import { ValidationError } from "./store.js";

export const PROFILE_DIR = path.join(DATA_DIR, "browser-profile");
const META = path.join(DATA_DIR, "portal-signins.json");

export const PORTALS = {
  linkedin: { label: "LinkedIn", url: "https://www.linkedin.com/login" },
  indeed: { label: "Indeed", url: "https://secure.indeed.com/auth" },
  naukri: { label: "Naukri", url: "https://www.naukri.com/nlogin/login" },
  glassdoor: { label: "Glassdoor", url: "https://www.glassdoor.com/profile/login_input.htm" },
  bayt: { label: "Bayt", url: "https://www.bayt.com/en/login/" },
  gulftalent: { label: "GulfTalent", url: "https://www.gulftalent.com/login" },
} as const;
export type PortalKey = keyof typeof PORTALS;

export function findBrowser(): string | null {
  const env = process.env;
  const candidates = [
    env.JOB_ASSISTANT_BROWSER,
    path.join(env["ProgramFiles"] ?? "C:\Program Files", "Google/Chrome/Application/chrome.exe"),
    path.join(env["ProgramFiles(x86)"] ?? "C:\Program Files (x86)", "Google/Chrome/Application/chrome.exe"),
    path.join(env["LOCALAPPDATA"] ?? "", "Google/Chrome/Application/chrome.exe"),
    path.join(env["ProgramFiles(x86)"] ?? "C:\Program Files (x86)", "Microsoft/Edge/Application/msedge.exe"),
    path.join(env["ProgramFiles"] ?? "C:\Program Files", "Microsoft/Edge/Application/msedge.exe"),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  return candidates.find((c): c is string => !!c && fs.existsSync(c)) ?? null;
}

type Meta = Partial<Record<PortalKey, string>>; // portal -> ISO time the user marked "signed in"
const readMeta = (): Meta => {
  try {
    return JSON.parse(fs.readFileSync(META, "utf8"));
  } catch {
    return {};
  }
};

export function browserStatus() {
  const meta = readMeta();
  return {
    browser: findBrowser(),
    profileDir: PROFILE_DIR,
    portals: (Object.keys(PORTALS) as PortalKey[]).map((k) => ({ key: k, label: PORTALS[k].label, signedInAt: meta[k] ?? null })),
  };
}

export function setSignedIn(portal: string, signedIn: boolean) {
  if (!(portal in PORTALS)) throw new ValidationError("unknown portal");
  const meta = readMeta();
  if (signedIn) meta[portal as PortalKey] = new Date().toISOString();
  else delete meta[portal as PortalKey];
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(META, JSON.stringify(meta, null, 2));
}

/** Open a URL (or a portal's sign-in page) in the app's persistent browser profile. */
export function openInProfile(target: { url?: string; portal?: string }): { opened: string } {
  const exe = findBrowser();
  if (!exe) throw new ValidationError("Chrome or Edge was not found. Set JOB_ASSISTANT_BROWSER in .env to its full path.");
  const url = target.portal ? PORTALS[target.portal as PortalKey]?.url : target.url;
  if (!url || !/^https?:\/\//i.test(url)) throw new ValidationError("A valid http(s) URL or portal is required");
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const child = spawn(exe, [`--user-data-dir=${PROFILE_DIR}`, "--no-first-run", "--no-default-browser-check", url], { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
  return { opened: url };
}
