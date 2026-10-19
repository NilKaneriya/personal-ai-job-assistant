/**
 * CV workflow: upload original (DOCX) -> extract text -> propose a tailored draft for a job -> user edits ->
 * render DOCX -> finalize. The original file is never modified.
 *
 * Truthfulness guard: a tailored CV may re-order, select and re-word what the original CV / profile already says.
 * It may NOT introduce skills (from the known skill lexicon or otherwise unlisted) that are absent from the original
 * CV text and the user's profile skills. assertTruthful() enforces this on every save/render/finalize.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import mammoth from "mammoth";
import { hasTerm, SKILL_LEXICON } from "./matching.js";
import { APP_ROOT, NotFoundError, ValidationError, type Profile, type Store } from "./store.js";

export const MAX_CV_BYTES = 5 * 1024 * 1024;
export const DATA_DIR = path.join(APP_ROOT, "data");

export interface CvLine {
  text: string;
  /** original = verbatim from the uploaded CV; edited = user changed wording; proposed = generated suggestion */
  origin: "original" | "edited" | "proposed";
}
export interface CvSection {
  heading: string;
  lines: CvLine[];
}
export interface TailoredContent {
  isTestData: boolean;
  targetJob: { id: number; title: string; company: string };
  name: string;
  contact: string[];
  summary: CvLine[];
  /** Skills to emphasise, ordered by relevance to the job. Each must appear in the original CV or profile. */
  highlightedSkills: string[];
  sections: CvSection[];
  notes: string[];
}

const HEADING_RE =
  /^(summary|profile|professional summary|objective|experience|work experience|professional experience|employment|education|skills|technical skills|key skills|projects|certifications?|awards|languages|achievements|interests|references)\s*:?$/i;

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export async function extractDocxText(buf: Buffer): Promise<string> {
  const r = await mammoth.extractRawText({ buffer: buf });
  return r.value.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function validateDocxUpload(filename: string, buf: Buffer) {
  if (!/\.docx$/i.test(filename)) throw new ValidationError("Only .docx files are supported (PDF input is not implemented)");
  if (buf.length === 0) throw new ValidationError("Empty file");
  if (buf.length > MAX_CV_BYTES) throw new ValidationError(`File too large (max ${MAX_CV_BYTES / 1024 / 1024} MB)`);
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) throw new ValidationError("File is not a valid .docx (zip signature missing)");
}

export async function uploadCv(store: Store, filename: string, buf: Buffer, isTestData = false) {
  const safe = path.basename(filename).replace(/[^\w.\- ]+/g, "_").slice(0, 120);
  validateDocxUpload(safe, buf);
  let text: string;
  try {
    text = await extractDocxText(buf);
  } catch {
    throw new ValidationError("Could not read this .docx file");
  }
  if (text.length < 20) throw new ValidationError("No readable text found in the document");
  const sha = crypto.createHash("sha256").update(buf).digest("hex");
  const dir = path.join(DATA_DIR, "cv");
  fs.mkdirSync(dir, { recursive: true });
  const stored = path.join(dir, `${sha.slice(0, 16)}.docx`);
  if (!fs.existsSync(stored)) fs.writeFileSync(stored, buf, { flag: "wx" }); // original is write-once, never altered
  return store.addCv({ filename: safe, storedPath: stored, sha256: sha, text, isTestData });
}

/** Split CV text into a header block and headed sections. */
export function parseCv(text: string): { header: string[]; sections: { heading: string; lines: string[] }[] } {
  const header: string[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  let cur: { heading: string; lines: string[] } | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (HEADING_RE.test(line)) {
      cur = { heading: line.replace(/:$/, ""), lines: [] };
      sections.push(cur);
    } else if (cur) cur.lines.push(line);
    else header.push(line);
  }
  return { header, sections };
}

/** Skill terms present in this text (from the lexicon plus the user's own profile skills). */
function skillsIn(text: string, extra: string[]): string[] {
  return [...new Set([...SKILL_LEXICON, ...extra.map((s) => s.toLowerCase())])].filter((s) => hasTerm(text, s));
}

export function draftTailoredCv(store: Store, jobId: number, cvId: number): { id: number; version: number } {
  const job = store.getJob(jobId);
  if (!job) throw new NotFoundError("job");
  const cv = store.getCv(cvId);
  if (!cv) throw new NotFoundError("cv");
  const profile = store.getProfile();
  const parsed = parseCv(cv.text);
  const jobText = `${job.title}\n${job.description ?? ""}`;
  const cvSkills = skillsIn(cv.text, profile?.skills ?? []);
  const wanted = skillsIn(jobText, profile?.skills ?? []);
  const matched = cvSkills.filter((s) => wanted.includes(s));
  const relevance = (line: string) => wanted.filter((s) => hasTerm(line, s)).length;

  const sections: CvSection[] = parsed.sections.map((s) => {
    const isSkills = /skill/i.test(s.heading);
    const lines: CvLine[] = s.lines.map((t) => ({ text: t, origin: "original" as const }));
    // Re-order only: lines that mention skills the job asks for float up within skills/projects blocks.
    // Experience entries keep their original order (dates/chronology must stay truthful).
    if (isSkills || /project/i.test(s.heading)) lines.sort((a, b) => relevance(b.text) - relevance(a.text));
    return { heading: s.heading, lines };
  });

  const yrs = profile?.yearsExperience;
  const summary: CvLine[] = [];
  if (matched.length) {
    summary.push({
      origin: "proposed",
      text: `${yrs ? `${yrs}+ years of experience. ` : ""}Relevant to ${job.title} at ${job.company}: ${matched.slice(0, 8).join(", ")}.`,
    });
  }
  const content: TailoredContent = {
    isTestData: cv.isTestData,
    targetJob: { id: job.id, title: job.title, company: job.company },
    name: parsed.header[0] ?? profile?.fullName ?? "",
    contact: parsed.header.slice(1),
    summary,
    highlightedSkills: matched,
    sections,
    notes: [
      "Draft generated from your original CV. Nothing was added that is not in your CV or profile.",
      "Review every line, edit as needed, then render the DOCX. Submit applications manually.",
      ...(matched.length ? [] : ["No overlap found between your CV skills and this posting's recognizable skills."]),
      ...wanted.filter((s) => !cvSkills.includes(s) && !["ai", "git"].includes(s)).slice(0, 8).map((s) => `Job mentions "${s}" — not found in your CV, so it was NOT added.`),
    ],
  };
  return store.createTailoredCv(jobId, cvId, content);
}

/** Throws if content introduces skills that the original CV / profile do not contain. */
export function assertTruthful(content: TailoredContent, originalText: string, profile: Profile | null) {
  const known = new Set(skillsIn(originalText, profile?.skills ?? []));
  const profileSkills = new Set((profile?.skills ?? []).map((s) => s.toLowerCase()));
  const body = [
    ...content.summary.map((l) => l.text),
    ...content.highlightedSkills,
    ...content.sections.flatMap((s) => s.lines.map((l) => l.text)),
  ].join("\n");
  const introduced = skillsIn(body, []).filter((s) => !known.has(s) && !profileSkills.has(s));
  const badHighlights = content.highlightedSkills.filter((s) => !known.has(s.toLowerCase()) && !profileSkills.has(s.toLowerCase()));
  const all = [...new Set([...introduced, ...badHighlights.map((s) => s.toLowerCase())])];
  if (all.length) {
    throw new ValidationError(`Content mentions skills that are not in your original CV or profile: ${all.join(", ")}. Remove them or add them to your profile first.`);
  }
  // Lines claimed to be original must really exist in the original CV.
  const origLines = new Set(originalText.split("\n").map(norm));
  for (const s of content.sections)
    for (const l of s.lines)
      if (l.origin === "original" && !origLines.has(norm(l.text))) l.origin = "edited"; // honest labelling of changed wording
}

export function updateDraft(store: Store, id: number, content: TailoredContent) {
  const t = store.getTailoredCv(id);
  if (!t) throw new NotFoundError("tailored cv");
  const cv = store.getCv(t.baseCvId)!;
  assertTruthful(content, cv.text, store.getProfile());
  store.updateTailoredCv(id, { content });
}

export async function renderDocx(content: TailoredContent, status: "draft" | "final"): Promise<Buffer> {
  const P = (text: string, opts: { spacing?: { after: number } } = {}) => new Paragraph({ children: [new TextRun(text)], ...opts });
  const children: Paragraph[] = [];
  if (status === "draft" || content.isTestData) {
    children.push(
      new Paragraph({
        children: [new TextRun({ text: `${status === "draft" ? "DRAFT — for review, not final" : ""}${content.isTestData ? " [TEST DATA]" : ""}`.trim(), bold: true, color: "C00000" })],
      }),
    );
  }
  children.push(new Paragraph({ children: [new TextRun({ text: content.name, bold: true, size: 36 })], alignment: AlignmentType.LEFT }));
  for (const c of content.contact) children.push(P(c));
  if (content.summary.length) {
    children.push(new Paragraph({ text: "Summary", heading: HeadingLevel.HEADING_2 }));
    for (const l of content.summary) children.push(P(l.text));
  }
  if (content.highlightedSkills.length) {
    children.push(new Paragraph({ text: "Key skills for this role", heading: HeadingLevel.HEADING_2 }));
    children.push(P(content.highlightedSkills.join(" · ")));
  }
  for (const s of content.sections) {
    children.push(new Paragraph({ text: s.heading, heading: HeadingLevel.HEADING_2 }));
    for (const l of s.lines) children.push(P(l.text, { spacing: { after: 60 } }));
  }
  const doc = new Document({ creator: "Personal AI Job Assistant", title: `CV - ${content.targetJob.title} @ ${content.targetJob.company}`, sections: [{ children }] });
  return Buffer.from(await Packer.toBuffer(doc));
}

export async function renderAndStore(store: Store, id: number): Promise<string> {
  const t = store.getTailoredCv(id);
  if (!t) throw new NotFoundError("tailored cv");
  const cv = store.getCv(t.baseCvId)!;
  assertTruthful(t.content, cv.text, store.getProfile());
  const buf = await renderDocx(t.content, t.status);
  const dir = path.join(DATA_DIR, "generated");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `cv-job${t.jobId}-v${t.version}-${t.status}.docx`);
  fs.writeFileSync(file, buf);
  store.updateTailoredCv(id, { docxPath: file });
  return file;
}

export async function finalizeTailored(store: Store, id: number) {
  const t = store.getTailoredCv(id);
  if (!t) throw new NotFoundError("tailored cv");
  const cv = store.getCv(t.baseCvId)!;
  assertTruthful(t.content, cv.text, store.getProfile());
  store.updateTailoredCv(id, { status: "final" });
  return renderAndStore(store, id);
}
