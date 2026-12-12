import DOMPurify from "dompurify";
import JSZip from "jszip";
import type { Snapshot } from "./documents";
export function clean(html: string) {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: [
      "style",
      "form",
      "input",
      "button",
      "iframe",
      "object",
      "embed",
      "link",
      "meta",
      "base",
    ],
    FORBID_ATTR: ["contenteditable"],
  });
}
export function hasUnsupportedHTML(html: string) {
  // Compare DOM serialization on both sides so entity spelling and other
  // harmless parser normalization are not mistaken for removed active content.
  // Templates keep the comparison detached and their contents inert.
  const original = document.createElement("template");
  const sanitized = document.createElement("template");
  original.innerHTML = html;
  sanitized.innerHTML = clean(html);
  return original.innerHTML !== sanitized.innerHTML;
}
export function frameSource(doc: Snapshot, editable = true) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'"><style>${doc.css.replace(/<\/style/gi, "<\\/style")}</style></head><body ${editable ? 'contenteditable="true"' : ""}>${clean(doc.html)}</body></html>`;
}
export async function exportSource(doc: Snapshot) {
  const zip = new JSZip();
  zip.file(
    "document.html",
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"></head><body>${clean(doc.html)}</body></html>`,
  );
  zip.file("styles.css", doc.css);
  return zip.generateAsync({ type: "blob" });
}
export async function importSource(file: File): Promise<Snapshot> {
  const zip = await JSZip.loadAsync(file);
  const h = zip.file("document.html"),
    c = zip.file("styles.css");
  if (!h || !c) throw Error("ZIP must contain document.html and styles.css");
  const [html, css] = await Promise.all([h.async("string"), c.async("string")]);
  if (html.length + css.length > 32 * 1024 * 1024)
    throw Error("Source too large (32 MB maximum)");
  return {
    html: clean(
      new DOMParser().parseFromString(html, "text/html").body.innerHTML,
    ),
    css,
  };
}
export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
