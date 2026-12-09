import { RE2JS } from "re2js";
export type Source = "html" | "css";
export type Snapshot = { html: string; css: string };
export type TextDiff = { start: number; remove: string; insert: string };
export type RevisionDiff = Partial<Record<Source | "title", TextDiff>>;
export type Doc = Snapshot & {
  id: string;
  title: string;
  revision: number;
  version: number;
  history: RevisionDiff[];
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
    version: 0,
    history: [],
  };
}
// A reverse diff replaces only the changed span, retaining no full snapshots.
function diff(current: string, previous: string): TextDiff | undefined {
  if (current === previous) return;
  let start = 0;
  while (
    start < current.length &&
    start < previous.length &&
    current[start] === previous[start]
  )
    start++;
  let end = current.length,
    previousEnd = previous.length;
  while (
    end > start &&
    previousEnd > start &&
    current[end - 1] === previous[previousEnd - 1]
  ) {
    end--;
    previousEnd--;
  }
  return {
    start,
    remove: current.slice(start, end),
    insert: previous.slice(start, previousEnd),
  };
}
export function sameContent(
  a: Snapshot & { title: string },
  b: Snapshot & { title: string },
) {
  return a.html === b.html && a.css === b.css && a.title === b.title;
}
function reverseDiff(
  current: Snapshot & { title: string },
  previous: Snapshot & { title: string },
): RevisionDiff {
  const result: RevisionDiff = {};
  for (const key of ["html", "css", "title"] as const) {
    const patch = diff(current[key], previous[key]);
    if (patch) result[key] = patch;
  }
  return result;
}
export function change(doc: Doc, next: Snapshot): Doc {
  if (next.html === doc.html && next.css === doc.css) return doc;
  return { ...doc, ...next, version: doc.version + 1 };
}
export function saveDoc(doc: Doc, previous: Doc): Doc {
  if (
    sameContent(doc, previous) &&
    doc.history.length === previous.history.length
  )
    return doc;
  // Saving after undo continues from that revision, rather than adding an
  // inverse of the undo that would send the next Undo forwards again.
  let origin = previous;
  while (origin.history.length > doc.history.length) origin = undo(origin);
  const patch = reverseDiff(doc, origin);
  return {
    ...doc,
    revision: previous.revision + 1,
    history: Object.keys(patch).length
      ? [...origin.history, patch].slice(-100)
      : origin.history,
  };
}
export function undo(doc: Doc): Doc {
  const patch = doc.history.at(-1);
  if (!patch) return doc;
  const next = {
    ...doc,
    version: doc.version + 1,
    history: doc.history.slice(0, -1),
  };
  for (const key of ["html", "css", "title"] as const) {
    const part = patch[key];
    if (part) {
      if (
        doc[key].slice(part.start, part.start + part.remove.length) !==
        part.remove
      )
        throw Error("Revision diff does not match document");
      next[key] =
        doc[key].slice(0, part.start) +
        part.insert +
        doc[key].slice(part.start + part.remove.length);
    }
  }
  return next;
}
export function loadRevision(doc: Doc, revision: number): Doc {
  if (
    !Number.isInteger(revision) ||
    revision > doc.revision ||
    revision < doc.revision - doc.history.length
  )
    throw Error("Saved revision is unavailable");
  let historical = doc;
  for (let i = doc.revision; i > revision; i--) historical = undo(historical);
  // Loading creates a draft against the latest save, retaining newer revisions.
  return {
    ...doc,
    html: historical.html,
    css: historical.css,
    title: historical.title,
    version: doc.version + 1,
  };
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
    revision: doc.version,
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
  return text.split("\n").map((s, i) => {
    const m = /^([1-9]\d*) (.*)$/.exec(s);
    if (!m)
      throw Error(
        `Every line must have a line number, space, and contents (payload row ${i + 1}). Encode a blank source line as a number plus a space, e.g. "12 "; do not append an unnumbered trailing newline. No edit was applied.`,
      );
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
  if (doc.version !== revision)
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
      throw Error(
        `Old lines do not match exactly at source line ${start + i}. No edit was applied. Read the affected range again and copy its actual numbered lines, not a rejected draft.`,
      );
  for (const [i, line] of next.entries())
    if (line.n !== start + i)
      throw Error(
        `New line numbers must be consecutive from the first old line: expected ${start + i}, received ${line.n} at replacement row ${i + 1}. Renumber without duplicates or gaps. No edit was applied.`,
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
    revision: doc.version,
    matches: hits,
    limitReached: hits.length === limit,
  };
}
export const STORAGE_KEY = "writer.v1";
export function loadDocs(storage: Pick<Storage, "getItem">): Doc[] {
  try {
    const value = JSON.parse(storage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(value)) return [];
    return value.flatMap((d): Doc[] => {
      if (
        !d ||
        typeof d.id !== "string" ||
        typeof d.title !== "string" ||
        typeof d.html !== "string" ||
        typeof d.css !== "string" ||
        !Number.isInteger(d.revision) ||
        !Array.isArray(d.history)
      )
        return [];
      const legacy = d.history.every(
        (h: any) =>
          h && typeof h.html === "string" && typeof h.css === "string",
      );
      if (legacy) {
        let current = { html: d.html, css: d.css, title: d.title };
        const history: RevisionDiff[] = [];
        for (const old of [...d.history].reverse()) {
          const previous = { ...old, title: d.title };
          history.unshift(reverseDiff(current, previous));
          current = previous;
        }
        return [
          {
            ...d,
            version: Number.isInteger(d.version) ? d.version : d.revision,
            history: history.slice(-100),
          },
        ];
      }
      if (
        !Number.isInteger(d.version) ||
        !d.history.every(
          (h: any) =>
            h &&
            typeof h === "object" &&
            !Array.isArray(h) &&
            Object.entries(h).every(
              ([key, p]: [string, any]) =>
                ["html", "css", "title"].includes(key) &&
                p &&
                Number.isInteger(p.start) &&
                p.start >= 0 &&
                typeof p.remove === "string" &&
                typeof p.insert === "string",
            ),
        )
      )
        return [];
      return [d];
    });
  } catch {
    return [];
  }
}
