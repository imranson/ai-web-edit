import { describe, it, expect } from "vitest";
import {
  createDoc,
  change,
  undo,
  readDoc,
  findDoc,
  editDoc,
  loadDocs,
  loadRevision,
  saveDoc,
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
    expect(next.revision).toBe(0);
    expect(next.history).toEqual([]);
    const saved = saveDoc(next, d);
    expect(saved.revision).toBe(1);
    expect(undo(saved).html).toBe(d.html);
    expect(undo(saved).version).toBe(2);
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
      d = saveDoc(change(d, { html: String(i), css: d.css }), d);
    expect(d.history).toHaveLength(100);
    expect(change(d, d)).toBe(d);
  });
  it("preserves numbered blank lines and reports precise payload recovery guidance", () => {
    const doc = { ...createDoc(), html: "a\n\nb" };
    expect(editDoc(doc, "html", 0, "1 a\n2 \n3 b", "1 A\n2 \n3 B").html).toBe(
      "A\n\nB",
    );
    expect(() => editDoc(doc, "html", 0, "1 a", "1 A\n2")).toThrow(
      "payload row 2",
    );
    for (const replacement of ["1 A\n1 B", "1 A\n3 B"])
      expect(() => editDoc(doc, "html", 0, "1 a", replacement)).toThrow(
        /expected 2, received .*replacement row 2/,
      );
    expect(() => editDoc(doc, "html", 0, "1 rejected draft", "1 B")).toThrow(
      /Read the affected range again/,
    );
    expect(doc.html).toBe("a\n\nb");
    const next = editDoc(doc, "html", 0, "1 a", "1 A");
    expect(() =>
      editDoc(next, "css", 0, readDoc(doc, "css", 1, 1).lines, "1 p {}"),
    ).toThrow(/Document changed/);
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

it("saves one diff for a batch, including CSS and title, and skips unchanged saves", () => {
  const initial = {
    ...createDoc(),
    html: "<p>Original</p>",
    css: "p { color: red }",
  };
  let draft = change(initial, { ...initial, html: "<p>O</p>" });
  draft = change(draft, { ...draft, html: "<p>Updated</p>" });
  draft = {
    ...change(draft, { ...draft, css: "p { color: blue }" }),
    title: "Renamed",
  };
  expect(draft.history).toEqual([]);
  const saved = saveDoc(draft, initial);
  expect(saved.revision).toBe(1);
  expect(saved.history).toHaveLength(1);
  expect(saved.history[0].css).toEqual({
    start: 11,
    remove: "blue",
    insert: "red",
  });
  expect(saved.history[0]).not.toHaveProperty("html.html");
  expect(undo(saved)).toMatchObject({
    html: initial.html,
    css: initial.css,
    title: initial.title,
  });
  expect(saveDoc(saved, saved)).toBe(saved);
  expect(loadDocs({ getItem: () => JSON.stringify([saved]) })).toEqual([saved]);
});
it("rejects stale agent edits even before a manual save", () => {
  const d = createDoc();
  const draft = change(d, { ...d, css: "new CSS" });
  expect(draft.revision).toBe(0);
  expect(() =>
    editDoc(draft, "html", 0, "1 " + d.html.split("\n")[0], "1 replacement"),
  ).toThrow("Document changed");
});
it("migrates legacy snapshots to reversible diffs and ignores invalid records", () => {
  const d = {
    ...createDoc(),
    html: "latest",
    revision: 2,
    history: [
      { html: "first", css: "one" },
      { html: "second", css: "two" },
    ],
  };
  const [loaded] = loadDocs({ getItem: () => JSON.stringify([null, d]) });
  expect(loaded.history).toHaveLength(2);
  expect(undo(loaded).html).toBe("second");
  expect(undo(undo(loaded))).toMatchObject({ html: "first", css: "one" });
});

it("saves restored revisions and branches without adding an inverse undo", () => {
  const first = { ...createDoc(), html: "first" };
  const second = saveDoc(change(first, { ...first, html: "second" }), first);
  const third = saveDoc(change(second, { ...second, html: "third" }), second);
  const restored = undo(third);
  const saved = saveDoc(restored, third);
  expect(saved.revision).toBe(third.revision + 1);
  expect(saved.history).toHaveLength(1);
  expect(undo(saved).html).toBe("first");
  const branch = saveDoc(
    change(restored, { ...restored, html: "branch" }),
    third,
  );
  expect(undo(branch).html).toBe("second");
  expect(undo(undo(branch)).html).toBe("first");
  expect(branch.version).toBeGreaterThan(third.version);
});

it("loads historical content without truncating saved diffs and validates retained ranges", () => {
  const initial = { ...createDoc(), html: "first" };
  const second = saveDoc(
    change(initial, { ...initial, html: "second" }),
    initial,
  );
  const latest = saveDoc(change(second, { ...second, html: "latest" }), second);
  const restored = loadRevision(latest, 0);
  expect(restored.html).toBe("first");
  expect(restored.history).toEqual(latest.history);
  const saved = saveDoc(restored, latest);
  expect(saved.revision).toBe(3);
  expect(loadRevision(saved, 2).html).toBe("latest");
  expect(loadRevision(saved, 1).html).toBe("second");
  expect(() => loadRevision(latest, -1)).toThrow("unavailable");
  expect(() => loadRevision(latest, 3)).toThrow("unavailable");
  expect(() => loadRevision(latest, 0.5)).toThrow("unavailable");
  expect(() =>
    loadRevision({ ...latest, history: latest.history.slice(-1) }, 0),
  ).toThrow("unavailable");
});
