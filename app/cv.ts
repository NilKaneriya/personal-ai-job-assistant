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
import { AlignmentType, BorderStyle, Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import JSZip from "jszip";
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
  /** Line under the name. When set it replaces `originalHeadline` (the CV's own title line, e.g. "Unity Developer"). */
  headline?: string;
  originalHeadline?: string;
  /** Layout used when rendering: "original" edits your uploaded DOCX in place; others are generated layouts. */
  template?: CvTemplateId;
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

/** Name line vs the rest: if the profile name appears in the header, that is the name (the first line is often a job title). */
function splitHeader(header: string[], fullName?: string | null): { name: string; contact: string[] } {
  const at = fullName ? header.findIndex((h) => norm(h) === norm(fullName)) : -1;
  if (at >= 0) return { name: header[at], contact: header.filter((_, i) => i !== at) };
  return { name: header[0] ?? fullName ?? "", contact: header.slice(1) };
}

const SKILL_LABEL: Record<string, string> = { ai: "AI", llm: "LLM", llms: "LLMs", rag: "RAG", nlp: "NLP", sql: "SQL", "c#": "C#", "c++": "C++", aws: "AWS", gcp: "GCP", api: "API", ml: "ML", ci: "CI", cd: "CD" };
const skillLabel = (s: string) => SKILL_LABEL[s.toLowerCase()] ?? s.charAt(0).toUpperCase() + s.slice(1);
const joinList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const GENERIC_SKILLS = new Set(["ai", "git", "agile", "mobile", "optimization", "testing"]);

/**
 * A natural one-sentence summary from facts already in the CV/profile only: real background skills plus the
 * job-relevant skills (from the CV or that the user confirmed). No invented roles, employers or achievements.
 */
function composeSummary(years: number | null | undefined, relevant: string[]): string {
  // Only the skills the job asks for: the summary must lead with the target field, not the previous specialty.
  const rel = relevant.filter((s) => !GENERIC_SKILLS.has(s)).slice(0, 6).map(skillLabel);
  if (!rel.length) return "";
  const exp = years ? `${years}+ years of professional software development experience` : "Professional software development experience";
  return `${exp}, with hands-on skills in ${joinList(rel)}.`;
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
  // Skills the user explicitly confirmed (profile) that the CV text itself lacks, e.g. added from "Requirements not found".
  const confirmedExtra = [...new Set((profile?.skills ?? []).map((s) => s.toLowerCase()))].filter((s) => !hasTerm(cv.text, s) && wanted.includes(s));
  const matched = [...cvSkills.filter((s) => wanted.includes(s)), ...confirmedExtra];
  const relevance = (line: string) => wanted.filter((s) => hasTerm(line, s)).length;

  const yrs = profile?.yearsExperience;
  const summary: CvLine[] = [];
  const line = composeSummary(yrs, matched);
  if (line) summary.push({ origin: "proposed", text: line });
  // For a non-game job, the old (game-focused) summary is replaced by the tailored one. The uploaded CV is untouched.
  const gameJob = /\b(unity|unreal|game|games|gameplay)\b/i.test(jobText);
  const replaceSummary = !!line && !gameJob;

  const sections: CvSection[] = parsed.sections.filter((s) => !(replaceSummary && /^(professional )?(summary|profile|objective)$/i.test(s.heading))).map((s) => {
    const isSkills = /skill/i.test(s.heading);
    const lines: CvLine[] = s.lines.map((t) => ({ text: t, origin: "original" as const }));
    // Re-order only: lines that mention skills the job asks for float up within skills/projects blocks.
    // Experience entries keep their original order (dates/chronology must stay truthful).
    if (isSkills || /project/i.test(s.heading)) lines.sort((a, b) => relevance(b.text) - relevance(a.text));
    if (isSkills && confirmedExtra.length) lines.push({ text: `Additional: ${confirmedExtra.join(", ")}`, origin: "proposed" });
    return { heading: s.heading, lines };
  });
  if (confirmedExtra.length && !sections.some((s) => /skill/i.test(s.heading)))
    sections.push({ heading: "SKILLS", lines: [{ text: confirmedExtra.join(", "), origin: "proposed" }] });

  // Headline: a previous-specialty title ("Unity Developer") is swapped for a neutral one led by the job's skills.
  const hdr = splitHeader(parsed.header, profile?.fullName);
  const hAt = hdr.contact.findIndex(isHeadline);
  const topSkills = matched.filter((s) => !GENERIC_SKILLS.has(s)).slice(0, 3).map(skillLabel);
  const swapHeadline = hAt >= 0 && !gameJob && topSkills.length > 0;
  const content: TailoredContent = {
    isTestData: cv.isTestData,
    targetJob: { id: job.id, title: job.title, company: job.company },
    name: hdr.name,
    contact: swapHeadline ? hdr.contact.filter((_, i) => i !== hAt) : hdr.contact,
    ...(swapHeadline ? { headline: `Software Developer | ${topSkills.join(", ")}`, originalHeadline: hdr.contact[hAt] } : {}),
    template: "original" as CvTemplateId,
    summary,
    highlightedSkills: matched,
    sections,
    notes: [
      "Draft generated from your original CV. Nothing was added that is not in your CV or profile.",
      ...(confirmedExtra.length ? [`You confirmed these skills yourself (not in the original CV text): ${confirmedExtra.join(", ")}.`] : []),
      ...(replaceSummary ? ["Your original summary is game-focused, so it was replaced with one led by this job's skills (your uploaded CV is unchanged)."] : []),
      ...(swapHeadline ? [`Headline changed from "${hdr.contact[hAt]}" to a neutral one — edit it if you prefer something else.`] : []),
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
  // The target job title/company are what the CV is aimed at, not claims about the candidate.
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const targetRe = new RegExp([content.targetJob.title, content.targetJob.company].filter(Boolean).map(esc).join("|"), "gi");
  const body = [
    ...content.summary.map((l) => l.text.replace(targetRe, " ")),
    content.headline ?? "",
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
  if (content.template !== undefined && !isTemplateId(content.template)) throw new ValidationError("Unknown CV template");
  assertTruthful(content, cv.text, store.getProfile());
  store.updateTailoredCv(id, { content });
}

// ---------------- Templates ----------------
export const CV_TEMPLATES = [
  { id: "original", label: "My original CV layout", description: "Your uploaded DOCX, edited in place - identical fonts, spacing and styling." },
  { id: "modern", label: "Modern", description: "Calibri, blue accent headings with underline rules. Clean and readable." },
  { id: "classic", label: "Classic", description: "Times New Roman, centred name, ruled uppercase headings. Formal." },
  { id: "compact", label: "Compact / ATS", description: "Plain Arial, no colour or rules. Safest for applicant-tracking systems." },
] as const;
export type CvTemplateId = (typeof CV_TEMPLATES)[number]["id"];
export const isTemplateId = (v: unknown): v is CvTemplateId => CV_TEMPLATES.some((t) => t.id === v);

interface Style {
  font: string;
  size: number; // half-points
  nameSize: number;
  accent: string;
  align: (typeof AlignmentType)[keyof typeof AlignmentType];
  headingCaps: boolean;
  rule: boolean;
  contactJoined: boolean;
}
const STYLES: Record<Exclude<CvTemplateId, "original">, Style> = {
  modern: { font: "Calibri", size: 21, nameSize: 52, accent: "1F4E79", align: AlignmentType.LEFT, headingCaps: true, rule: true, contactJoined: true },
  classic: { font: "Times New Roman", size: 22, nameSize: 44, accent: "000000", align: AlignmentType.CENTER, headingCaps: true, rule: true, contactJoined: true },
  compact: { font: "Arial", size: 19, nameSize: 32, accent: "000000", align: AlignmentType.LEFT, headingCaps: true, rule: false, contactJoined: false },
};

/** A contact line that is really a job title / headline (no digits, '@', ':' or URL). */
const isHeadline = (s: string) => !!s && !/[\d@:/]/.test(s) && s.length < 60;

export async function renderDocx(content: TailoredContent, status: "draft" | "final"): Promise<Buffer> {
  const tpl = content.template && content.template !== "original" ? content.template : "modern";
  const st = STYLES[tpl as keyof typeof STYLES];
  const run = (text: string, o: { bold?: boolean; size?: number; color?: string; caps?: boolean; italics?: boolean } = {}) =>
    new TextRun({ text, font: st.font, size: o.size ?? st.size, bold: o.bold, color: o.color, allCaps: o.caps, italics: o.italics });
  const P = (text: string, after = 60, align = AlignmentType.LEFT as Style["align"]) => new Paragraph({ children: [run(text)], spacing: { after }, alignment: align });
  const children: Paragraph[] = [];

  if (status === "draft" || content.isTestData) {
    children.push(new Paragraph({ children: [run(`${status === "draft" ? "DRAFT — for review, not final" : ""}${content.isTestData ? " [TEST DATA]" : ""}`.trim(), { bold: true, color: "C00000" })] }));
  }
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, alignment: st.align, spacing: { after: 40 }, children: [run(content.name, { bold: true, size: st.nameSize, color: st.accent })] }));
  const headline = content.headline ?? (isHeadline(content.contact[0] ?? "") ? content.contact[0] : "");
  const contact = content.contact.filter((c) => c && c !== headline);
  if (headline) children.push(new Paragraph({ alignment: st.align, spacing: { after: 40 }, children: [run(headline, { size: st.size + 3, color: "595959" })] }));
  if (st.contactJoined) children.push(P(contact.join("  |  "), 120, st.align));
  else for (const c of contact) children.push(P(c, 20));

  const heading = (text: string) =>
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 220, after: 80 },
      keepNext: true,
      border: st.rule ? { bottom: { style: BorderStyle.SINGLE, size: 6, color: st.accent, space: 1 } } : undefined,
      children: [run(text, { bold: true, caps: st.headingCaps, color: st.accent, size: st.size + 2 })],
    });
  if (content.summary.length) {
    children.push(heading("Summary"));
    for (const l of content.summary) children.push(P(l.text));
  }
  if (content.highlightedSkills.length) {
    children.push(heading("Key skills for this role"));
    children.push(P(content.highlightedSkills.join(" · ")));
  }
  for (const s of content.sections) {
    children.push(heading(s.heading));
    for (const l of s.lines) children.push(P(l.text));
  }
  const doc = new Document({
    creator: "Personal AI Job Assistant",
    title: `CV - ${content.targetJob.title} @ ${content.targetJob.company}`,
    styles: { default: { document: { run: { font: st.font, size: st.size } } } },
    sections: [{ properties: { page: { margin: { top: 720, bottom: 720, left: 900, right: 900 } } }, children }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

/** Readable file name, e.g. Nil_Kaneriya_AI_Engineer_Hiire_co_CV.docx (never numeric). */
export function cvFileName(content: TailoredContent, fullName?: string | null): string {
  const part = (s: string, max: number) =>
    s.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, max).replace(/_+$/g, "");
  const title = content.targetJob.title.split(/\s[–—-]\s|[,(|:]/)[0]; // "AI Engineer – LLMs, GenAI…" -> "AI Engineer"
  const name = part(fullName || content.contact.find((c) => /^[A-Za-z][A-Za-z .'-]+$/.test(c) && c.split(" ").length <= 4 && c !== content.name) || content.name, 30);
  return [name, part(title, 36), part(content.targetJob.company, 24), "CV"].filter(Boolean).join("_") + ".docx";
}

/** Builds the DOCX for a tailored CV in its chosen template (original layout = edited copy of the uploaded file). */
export async function buildDocx(content: TailoredContent, status: "draft" | "final", cv: { storedPath: string }): Promise<Buffer> {
  if (!content.template || content.template === "original") {
    try {
      const src = [cv.storedPath, path.join(DATA_DIR, "cv", path.basename(cv.storedPath))].find((p) => p && fs.existsSync(p)); // DB path may predate a folder move
      if (src) return await renderFromTemplate(content, src, status);
    } catch {
      /* fall back to a generated layout */
    }
  }
  return renderDocx(content, status);
}

/** HTML preview generated FROM the real DOCX, so what you see is what the file contains. */
export async function previewHtml(content: TailoredContent, status: "draft" | "final", cv: { storedPath: string }): Promise<string> {
  const buf = await buildDocx(content, status, cv);
  const r = await mammoth.convertToHtml({ buffer: buf });
  return r.value;
}

const xmlDec = (t: string) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const xmlEnc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const T_RE = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
const paraText = (p: string) => xmlDec([...p.matchAll(T_RE)].map((m) => m[1]).join(""));
/** Replace the paragraph's text, keeping the first text run's formatting (font, size, bold…). */
function setParaText(p: string, text: string): string {
  let done = false;
  return p.replace(/<w:r(?:\s[^>]*)?>[\s\S]*?<\/w:r>/g, (run) => {
    if (!/<w:t[\s>]/.test(run)) return run; // keep tabs/breaks/drawings
    if (done) return "";
    done = true;
    return run.replace(/<w:t(?:\s[^>]*)?>[\s\S]*?<\/w:t>/, () => `<w:t xml:space="preserve">${xmlEnc(text)}</w:t>`);
  });
}

/**
 * Render by editing a copy of the ORIGINAL .docx so fonts, layout and styling stay identical (same template).
 * Removed/reworded lines are blanked, edited/proposed lines are inserted after their predecessor (cloning its
 * formatting) and the tailored summary goes under the summary heading. renderAndStore falls back to renderDocx on error.
 */
export async function renderFromTemplate(content: TailoredContent, originalPath: string, status: "draft" | "final" = "final"): Promise<Buffer> {
  const zip = await JSZip.loadAsync(fs.readFileSync(originalPath));
  const f = zip.file("word/document.xml");
  if (!f) throw new Error("no document.xml");
  const xml = await f.async("string");
  const parts = xml.split(/(<w:p[ >][\s\S]*?<\/w:p>)/g); // odd indexes are paragraphs
  const paras = parts.map((_, i) => i).filter((i) => i % 2 === 1);
  const find = (text: string, from = 0) => paras.find((i) => i >= from && norm(paraText(parts[i])) === norm(text));
  const after = new Map<number, string[]>();
  const push = (i: number, p: string) => after.set(i, [...(after.get(i) ?? []), p]);
  const kept = new Set<string>([content.name, ...content.contact, ...content.sections.flatMap((s) => [s.heading, ...s.lines.map((l) => l.text)])].map(norm));
  const isSummaryHeading = (t: string) => /^(professional |profile )?summary$/.test(t);
  const sumHead = paras.find((i) => isSummaryHeading(norm(paraText(parts[i])))); // only THIS heading is exempt from blanking
  // Headline swap: keep the original paragraph's formatting for the new text (applied after the blanking pass).
  const hAt = content.originalHeadline ? find(content.originalHeadline) : undefined;
  const hXml = hAt !== undefined ? parts[hAt] : "";
  // 1) blank original paragraphs the user removed or reworded (blank, not delete: keeps table cells valid)
  for (const i of paras) {
    const t = norm(paraText(parts[i]));
    if (t && !kept.has(t) && i !== sumHead) parts[i] = setParaText(parts[i], "");
  }
  if (hAt !== undefined && content.headline && norm(content.headline) !== norm(content.originalHeadline ?? "")) push(hAt, setParaText(hXml, content.headline));
  else if (hAt !== undefined && content.headline) parts[hAt] = hXml; // unchanged headline stays as in the original
  // 2) insert edited / proposed lines after their predecessor
  for (const s of content.sections) {
    let anchor = find(s.heading);
    for (const l of s.lines) {
      if (l.origin === "original") {
        const at = anchor === undefined ? undefined : find(l.text, anchor);
        if (at !== undefined) anchor = at;
      } else if (anchor !== undefined) push(anchor, setParaText(parts[anchor], l.text));
    }
  }
  // 3) tailored summary under the summary heading
  if (content.summary.length) {
    const h = sumHead;
    if (h !== undefined) {
      const body = paras.find((i) => i > h && norm(paraText(parts[i])) !== "");
      if (body !== undefined) for (const l of content.summary) push(h, setParaText(parts[body], l.text));
    }
  }
  if (status === "draft" || content.isTestData) {
    const first = paras.find((i) => norm(paraText(parts[i])) !== "");
    if (first !== undefined) parts[first] = setParaText(parts[first], `${status === "draft" ? "DRAFT — for review, not final" : ""}${content.isTestData ? " [TEST DATA]" : ""}`.trim()) + parts[first];
  }
  const out = parts.map((p, i) => (after.has(i) ? p + after.get(i)!.join("") : p)).join("");
  zip.file("word/document.xml", out);
  return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
}

export async function renderAndStore(store: Store, id: number): Promise<string> {
  const t = store.getTailoredCv(id);
  if (!t) throw new NotFoundError("tailored cv");
  const cv = store.getCv(t.baseCvId)!;
  assertTruthful(t.content, cv.text, store.getProfile());
  const buf = await buildDocx(t.content, t.status, cv);
  const dir = path.join(DATA_DIR, "generated");
  fs.mkdirSync(dir, { recursive: true });
  // Stored name is readable too; the id suffix only keeps two similar jobs from overwriting each other.
  const file = path.join(dir, cvFileName(t.content, store.getProfile()?.fullName).replace(/\.docx$/, `_${id}.docx`));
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
