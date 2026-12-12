import { change, type Doc } from "./documents";

export function insertAttachedImage(
  doc: Doc,
  markup: string,
  args: { revision: number; afterLine: number; alt: string; caption?: string },
): Doc {
  if (args.revision !== doc.version)
    throw Error(
      "Stale revision. Read the document again before inserting the image.",
    );
  const lines = doc.html.split("\n");
  if (
    !Number.isInteger(args.afterLine) ||
    args.afterLine < 0 ||
    args.afterLine > lines.length
  )
    throw Error(
      "afterLine must be between 0 (document start) and the current HTML line count.",
    );
  if (
    typeof args.alt !== "string" ||
    args.alt.length > 2000 ||
    (args.caption !== undefined &&
      (typeof args.caption !== "string" || args.caption.length > 5000))
  )
    throw Error(
      "Provide alt text (up to 2,000 characters) and an optional caption (up to 5,000 characters).",
    );
  const template = document.createElement("template");
  template.innerHTML = markup;
  const image = template.content.querySelector("img")!;
  image.alt = args.alt;
  let html = image.outerHTML;
  if (args.caption) {
    const figure = document.createElement("figure");
    const caption = document.createElement("figcaption");
    caption.textContent = args.caption;
    figure.append(image, caption);
    html = figure.outerHTML;
  }
  lines.splice(args.afterLine, 0, html);
  return change(doc, { html: lines.join("\n"), css: doc.css });
}
