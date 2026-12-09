import { RE2JS } from "re2js";
export type Source = "html" | "css";
export type Snapshot = { html: string; css: string };
export type Doc = Snapshot & {
  id: string;
  title: string;
  revision: number;
  history: Snapshot[];
};
export const defaultCSS =
  "body { font: 17px/1.65 Georgia, serif; max-width: 760px; margin: 48px auto; padding: 0 32px; color: #20252b; }\nh1, h2, h3 { line-height: 1.2; }\n@media print { body { margin: 0; max-width: none; } }";
export function createDoc(): Doc {
  return {
    id: crypto.randomUUID(),
    title: "Untitled document",
    html: "<h1>Untitled document</h1>\n<p>Start writing here, or ask the assistant.</p>",
    css: defaultCSS,
    revision: 0,
    history: [],
  };
}
export function change(doc: Doc, next: Snapshot): Doc {
  if (next.html === doc.html && next.css === doc.css) return doc;
  return {
    ...doc,
    ...next,
    revision: doc.revision + 1,
    history: [...doc.history, { html: doc.html, css: doc.css }].slice(-100),
  };
}
export function undo(doc: Doc): Doc {
  const prev = doc.history.at(-1);
  return prev
    ? {
        ...doc,
        ...prev,
        revision: doc.revision + 1,
        history: doc.history.slice(0, -1),
      }
    : doc;
}
export function readDoc(doc: Doc, source: Source, start = 1, end = start + 79) {
  const lines = doc[source].split("\n");
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    end < start
  )
    throw Error("Invalid inclusive line range");
  const stop = Math.min(end, start + 199, lines.length);
  return {
    revision: doc.revision,
    totalLines: lines.length,
    lines: lines
      .slice(start - 1, stop)
      .map((s, i) => `${start + i} ${s}`)
      .join("\n"),
    truncated: end > stop,
  };
}
function numbered(text: string) {
  if (!text) return [];
  return text.split("\n").map((s) => {
    const m = /^([1-9]\d*) (.*)$/.exec(s);
    if (!m)
      throw Error("Every line must have a line number, space, and contents");
    return { n: Number(m[1]), text: m[2] };
  });
}
export function editDoc(
  doc: Doc,
  source: Source,
  revision: number,
  oldLines: string,
  newLines: string,
): Doc {
  if (doc.revision !== revision)
    throw Error(
      "Document changed. Read the affected range again before retrying.",
    );
  const old = numbered(oldLines),
    next = numbered(newLines),
    lines = doc[source].split("\n");
  if (!old.length)
    throw Error(
      "oldLines must include at least one existing anchor line; include it in newLines for insertion.",
    );
  const start = old[0].n;
  for (const [i, line] of old.entries())
    if (line.n !== start + i || lines[line.n - 1] !== line.text)
      throw Error("Old lines do not match exactly");
  for (const [i, line] of next.entries())
    if (line.n !== start + i)
      throw Error(
        "New line numbers must be consecutive from the first old line",
      );
  lines.splice(start - 1, old.length, ...next.map((l) => l.text));
  return change(doc, {
    html: doc.html,
    css: doc.css,
    [source]: lines.join("\n"),
  });
}
export function findDoc(
  doc: Doc,
  source: Source,
  pattern: string,
  flags = "",
  start = 1,
  end = Number.MAX_SAFE_INTEGER,
  context = 0,
  limit = 30,
) {
  if (
    pattern.length > 2000 ||
    !Number.isInteger(start) ||
    start < 1 ||
    end < start
  )
    throw Error("Invalid search range or pattern");
  if (/[^ims]/.test(flags)) throw Error("Flags supported: i, m, s");
  const re = RE2JS.compile(
    pattern,
    (flags.includes("i") ? RE2JS.CASE_INSENSITIVE : 0) |
      (flags.includes("m") ? RE2JS.MULTILINE : 0) |
      (flags.includes("s") ? RE2JS.DOTALL : 0),
  );
  const lines = doc[source].split("\n");
  const lo = start - 1,
    hi = Math.min(end, lines.length);
  const content = lines.slice(lo, hi).join("\n");
  const matcher = re.matcher(content);
  const hits = [];
  limit = Math.min(100, Math.max(1, limit));
  context = Math.min(10, Math.max(0, context));
  while (hits.length < limit && matcher.find()) {
    const n = start + content.slice(0, matcher.start()).split("\n").length - 1;
    const last = n + (matcher.group() || "").split("\n").length - 1;
    hits.push({
      start: n,
      end: last,
      ...readDoc(
        doc,
        source,
        Math.max(start, n - context),
        Math.min(hi, last + context),
      ),
    });
  }
  return {
    revision: doc.revision,
    matches: hits,
    limitReached: hits.length === limit,
  };
}
export const STORAGE_KEY = "writer.v1";
export function loadDocs(storage: Pick<Storage, "getItem">): Doc[] {
  try {
    const value = JSON.parse(storage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(
      (d) =>
        typeof d.id === "string" &&
        typeof d.title === "string" &&
        typeof d.html === "string" &&
        typeof d.css === "string" &&
        Number.isInteger(d.revision) &&
        Array.isArray(d.history) &&
        d.history.every(
          (h: Snapshot) =>
            typeof h.html === "string" && typeof h.css === "string",
        ),
    );
  } catch {
    return [];
  }
}
