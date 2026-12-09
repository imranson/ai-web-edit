import { describe, it, expect } from "vitest";
import {
  createDoc,
  change,
  undo,
  readDoc,
  findDoc,
  editDoc,
  loadDocs,
} from "../src/documents";
describe("document tools and history", () => {
  it("reads bounded inclusive numbered ranges", () => {
    const d = { ...createDoc(), html: "a\nb\nc" };
    expect(readDoc(d, "html", 2, 3).lines).toBe("2 b\n3 c");
    expect(() => readDoc(d, "html", 0, 3)).toThrow();
    expect(
      readDoc(
        { ...d, html: Array(300).fill("x").join("\n") },
        "html",
        1,
        300,
      ).lines.split("\n"),
    ).toHaveLength(200);
  });
  it("edits exact old/new numbered lines and undoes changes", () => {
    const d = { ...createDoc(), html: "a\nb\nc" };
    const next = editDoc(d, "html", 0, "2 b", "2 B\n3 extra");
    expect(next.html).toBe("a\nB\nextra\nc");
    expect(undo(next).html).toBe(d.html);
    expect(undo(next).revision).toBe(2);
  });
  it("rejects stale revisions, mismatches and missing or nonconsecutive numbers", () => {
    const d = { ...createDoc(), html: "a\nb" };
    for (const args of [
      [1, "1 a", "1 A"],
      [0, "1 wrong", "1 A"],
      [0, "a", "1 A"],
      [0, "1 a", "2 A"],
      [0, "1 a\n3 b", "1 A"],
    ] as const)
      expect(() => editDoc(d, "html", args[0], args[1], args[2])).toThrow();
  });
  it("inserts using anchor, deletes, edits css, and keeps undo bounded", () => {
    let d = { ...createDoc(), html: "a\nb" };
    expect(editDoc(d, "html", 0, "1 a", "1 a\n2 inserted").html).toBe(
      "a\ninserted\nb",
    );
    expect(editDoc(d, "html", 0, "1 a", "").html).toBe("b");
    expect(editDoc({ ...d, css: "a" }, "css", 0, "1 a", "1 b").css).toBe("b");
    for (let i = 0; i < 110; i++)
      d = change(d, { html: String(i), css: d.css });
    expect(d.history).toHaveLength(100);
    expect(change(d, d)).toBe(d);
  });
  it("finds regex across lines with context and output limits safely", () => {
    const d = { ...createDoc(), html: "Alpha\nbeta\nAlpha\nbeta" };
    expect(
      findDoc(d, "html", "alpha\\nbeta", "i", 1, 4, 0, 1).matches[0].lines,
    ).toBe("1 Alpha\n2 beta");
    expect(findDoc(d, "html", "Alpha", "", 1, 4, 1).matches).toHaveLength(2);
    expect(() => findDoc(d, "html", "(?<=x)y")).toThrow();
    expect(() => findDoc(d, "html", "x", "g")).toThrow();
    expect(
      findDoc({ ...d, html: "a".repeat(50000) + "!" }, "html", "(a+)+$")
        .matches,
    ).toHaveLength(0);
  });
  it("loads multiple browser docs and tolerates corrupt data", () => {
    const docs = [createDoc(), createDoc()];
    expect(loadDocs({ getItem: () => JSON.stringify(docs) })).toEqual(docs);
    expect(loadDocs({ getItem: () => "{bad" })).toEqual([]);
    expect(loadDocs({ getItem: () => JSON.stringify([{}]) })).toEqual([]);
  });
});
