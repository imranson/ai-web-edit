// @vitest-environment jsdom
import { expect, it } from "vitest";
import { createDoc } from "../src/documents";
import { insertAttachedImage } from "../src/image-tools";
import { hasUnsupportedHTML } from "../src/files";

it("escapes image alt text and captions and rejects stale revisions and invalid positions", () => {
  const doc = createDoc();
  const markup =
    '<img src="data:image/png;base64,YQ==" style="max-width:100%">';
  const args = {
    revision: 0,
    afterLine: 1,
    alt: '" onerror="alert(1)',
    caption: "<script>alert(1)</script>",
  };
  const next = insertAttachedImage(doc, markup, args);
  expect(hasUnsupportedHTML(next.html)).toBe(false);
  expect(next.html).toContain("&lt;script&gt;");
  expect(next.version).toBe(1);
  expect(next.css).toBe(doc.css);
  expect(() => insertAttachedImage(next, markup, args)).toThrow(
    "Stale revision",
  );
  for (const afterLine of [-1, 1.5, 99])
    expect(() =>
      insertAttachedImage(doc, markup, { ...args, afterLine }),
    ).toThrow("afterLine");
});
