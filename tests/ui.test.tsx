// @vitest-environment jsdom
import React from "react";
import { it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import App from "../src/App";
const DEFAULT_MODEL = "test-model:cloud";
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ model: DEFAULT_MODEL, contextCapacity: 65536 }),
        ),
      ),
  );
});
import {
  createDoc,
  loadDocs,
  saveDoc,
  STORAGE_KEY,
  undo,
} from "../src/documents";
import {
  clean,
  frameSource,
  exportSource,
  importSource,
  hasUnsupportedHTML,
} from "../src/files";
import JSZip from "jszip";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it("creates and renames multiple browser documents and deletes files", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<App />);
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "First" },
  });
  fireEvent.click(screen.getByText("Save"));
  fireEvent.click(screen.getByText("+ New document"));
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "Second" },
  });
  fireEvent.click(screen.getByText("Save"));
  expect(
    JSON.parse(localStorage.getItem(STORAGE_KEY)!).map((d: any) => d.title),
  ).toEqual(["First", "Second"]);
  fireEvent.click(screen.getByText("Delete document"));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "First",
  );
  expect(screen.queryByText("Settings")).toBeNull();
  fireEvent.click(screen.getByText("Clear all files"));
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]")).toEqual([]);
  expect(screen.getByText("Your writing workspace")).toBeTruthy();
});
it("uses editable sandboxed document and invokes PDF browser print", async () => {
  const { container } = render(<App />);
  const frame = container.querySelector("iframe")!;
  expect(frame.sandbox?.toString() || frame.getAttribute("sandbox")).toContain(
    "allow-modals",
  );
  expect(frame.srcdoc).toContain('contenteditable="true"');
  const spy = vi
    .spyOn(frame.contentWindow!, "print")
    .mockImplementation(() => {});
  vi.spyOn(frame.contentWindow!, "focus").mockImplementation(() => {});
  fireEvent.click(screen.getByText("PDF / Print"));
  expect(spy).toHaveBeenCalled();
});
it("keeps typing as a draft and saves one diff manually across reload", async () => {
  const { container, unmount } = render(<App />);
  fireEvent.click(screen.getByText("Save"));
  const original = localStorage.getItem(STORAGE_KEY)!;
  const frame = container.querySelector("iframe")!;
  fireEvent.load(frame);
  const body = frame.contentDocument!.body;
  for (const html of ["<p>H</p>", "<p>Human</p>", "<p>Human typing</p>"]) {
    body.innerHTML = html;
    fireEvent.input(body);
  }
  expect(localStorage.getItem(STORAGE_KEY)).toBe(original);
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  expect(screen.getByText(/Revision 0/, { selector: "small" })).toBeTruthy();
  fireEvent.click(screen.getByText("Save"));
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!)[0];
  expect(saved.html).toBe("<p>Human typing</p>");
  expect(saved.revision).toBe(1);
  expect(saved.history).toHaveLength(1);
  expect(saved.history[0].html).toHaveProperty("insert");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled,
  ).toBe(true);
  unmount();
  render(<App />);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)[0]).toEqual(saved);
  expect(screen.getByRole("status").textContent).toBe("Saved");
  expect(
    screen.getByTitle<HTMLIFrameElement>("Editable document").srcdoc,
  ).toContain(saved.html);
});
it("saves only the active document and preserves other drafts on switching", () => {
  render(<App />);
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "First draft" },
  });
  fireEvent.click(screen.getByText("+ New document"));
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "Second saved" },
  });
  fireEvent.keyDown(window, { key: "s", ctrlKey: true });
  expect(
    JSON.parse(localStorage.getItem(STORAGE_KEY)!).map((d: any) => d.title),
  ).toEqual(["Second saved"]);
  fireEvent.click(screen.getByRole("button", { name: "First draft" }));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "First draft",
  );
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  fireEvent.click(screen.getByText("Save"));
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toHaveLength(2);
});
it("keeps unsaved changes when browser storage fails", () => {
  render(<App />);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw Error("quota");
  });
  fireEvent.click(screen.getByText("Save"));
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  expect(screen.getByText(/Browser storage is full/)).toBeTruthy();
});
it("renders streamed Markdown, context usage, activity and new chat", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ model: DEFAULT_MODEL, contextCapacity: 65536 }),
        ),
      )
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            message: { content: "**Hello**" },
            done: true,
            prompt_eval_count: 40,
            eval_count: 2,
          }) + "\n",
        ),
      ),
  );
  render(<App />);
  await waitFor(() => expect(screen.getByText(DEFAULT_MODEL)).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Write" },
  });
  fireEvent.click(screen.getByText("Send"));
  await waitFor(() => expect(screen.getByText("Hello").tagName).toBe("STRONG"));
  expect(screen.getByText("Context: 42 / 65,536 tokens (0%)")).toBeTruthy();
  expect(screen.getByText("Working on your request…")).toBeTruthy();
  expect(screen.getByText(DEFAULT_MODEL)).toBeTruthy();
  fireEvent.click(screen.getByText("New chat"));
  expect(screen.queryByText("Hello")).toBeNull();
  vi.unstubAllGlobals();
});
it("sanitizes active HTML and enforces iframe CSP", () => {
  expect(clean('<script>alert(1)</script><p onclick="bad()">safe</p>')).toBe(
    "<p>safe</p>",
  );
  const source = frameSource({ html: "<p>hello</p>", css: "p { color: red }" });
  expect(source).toContain("default-src 'none'");
  expect(source).toContain("color: red");
});
it.each([
  '<p class="slide">&mdash; &ndash; &rarr; &nbsp; &amp; &lt; &#947; &#x3b3;</p>',
  "<p>— – → · γ</p>",
  '<p title="A &amp; B">&lt;script&gt; is text</p>',
  '<div class="slide"><p>Safe</p></div>',
])("accepts harmless HTML serialization differences: %s", (html) => {
  expect(hasUnsupportedHTML(html)).toBe(false);
});
it.each([
  "<script>alert(1)</script><p>Safe</p>",
  '<p onclick="alert(1)">Click</p>',
  '<img src="x" onerror="alert(1)">',
  '<a href="javascript:alert(1)">Click</a>',
  '<a href="java&#x73;cript:alert(1)">Click</a>',
  "<form><input></form>",
  '<iframe src="https://example.com"></iframe>',
  '<object data="https://example.com"></object>',
  '<link rel="stylesheet" href="https://example.com/style.css">',
  "<style>p { color: red }</style>",
])("still rejects unsupported active HTML: %s", (html) => {
  expect(hasUnsupportedHTML(html)).toBe(true);
});
it("exports HTML and CSS together with a one click source bundle", async () => {
  const blob = await exportSource({
    html: "<h1>Hello</h1>",
    css: "h1{color:red}",
  });
  const reader = new FileReader();
  const data = await new Promise<ArrayBuffer>((resolve, reject) => {
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(blob);
  });
  const zip = await JSZip.loadAsync(data);
  expect(await zip.file("document.html")!.async("string")).toContain(
    "styles.css",
  );
  expect(await zip.file("styles.css")!.async("string")).toBe("h1{color:red}");
});
it("imports bundled source and rejects missing files", async () => {
  const zip = new JSZip();
  zip.file(
    "document.html",
    "<html><body><h1>Imported</h1><script>bad()</script></body></html>",
  );
  zip.file("styles.css", "h1{color:blue}");
  const blob = await zip.generateAsync({ type: "blob" });
  const result = await importSource(blob as File);
  expect(result.html).toBe("<h1>Imported</h1>");
  expect(result.css).toContain("blue");
  await expect(
    importSource((await new JSZip().generateAsync({ type: "blob" })) as File),
  ).rejects.toThrow("must contain");
});

it("collapses panels independently and preserves the chat draft and editor", async () => {
  render(<App />);
  await waitFor(() => expect(screen.getByText(DEFAULT_MODEL)).toBeTruthy());
  const editor = screen.getByTitle("Editable document");
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Draft request" },
  });
  fireEvent.click(screen.getByText("Hide sidebar"));
  expect(document.getElementById("document-library")!.hidden).toBe(true);
  expect(document.getElementById("assistant-chat")!.hidden).toBe(false);
  fireEvent.click(screen.getByText("Hide chat"));
  expect(document.getElementById("assistant-chat")!.hidden).toBe(true);
  fireEvent.click(screen.getByText("Show sidebar"));
  fireEvent.click(screen.getByText("Show chat"));
  expect(document.getElementById("document-library")!.hidden).toBe(false);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(
    "Draft request",
  );
  expect(screen.getByTitle("Editable document")).toBe(editor);
});
it("shows usage without inventing a capacity when metadata is unavailable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          model: DEFAULT_MODEL,
          contextCapacity: null,
          contextError: "Metadata unavailable",
        }),
      ),
    ),
  );
  render(<App />);
  await waitFor(() =>
    expect(
      screen.getByText(/Capacity unavailable: Metadata unavailable/),
    ).toBeTruthy(),
  );
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it.each([
  "success",
  "before failure",
  "after failure",
  "stale",
  "unchanged",
  "entities",
  "active content",
] as const)("checkpoints assistant edits: %s", async (scenario) => {
  const initial = { ...createDoc(), html: "<p>Original</p>" };
  localStorage.setItem(STORAGE_KEY, JSON.stringify([initial]));
  const writes: any[] = [];
  const setItem = Storage.prototype.setItem;
  let attempts = 0;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    attempts++;
    if (
      (scenario === "before failure" && attempts === 1) ||
      (scenario === "after failure" && attempts === 2)
    )
      throw Error("quota");
    writes.push(JSON.parse(value)[0]);
    setItem.call(this, key, value);
  });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ model: DEFAULT_MODEL, contextCapacity: 65536 }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: {
              tool_calls: [
                {
                  function: {
                    name: "edit_doc",
                    arguments: {
                      source: "html",
                      revision: scenario === "stale" ? 0 : 1,
                      oldLines: "1 <p>Human draft</p>",
                      newLines:
                        scenario === "entities"
                          ? "1 <p>&mdash; &ndash; &rarr; &nbsp; &amp; γ</p>"
                          : scenario === "active content"
                            ? '1 <p onclick="bad()">Unsafe</p>'
                            : scenario === "unchanged"
                              ? "1 <p>Human draft</p>"
                              : "1 <p>Assistant edit</p>",
                    },
                  },
                },
              ],
            },
            done: true,
          }) + "\n",
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: { content: "Finished" }, done: true }) +
            "\n",
        ),
      ),
  );
  const { container } = render(<App />);
  await waitFor(() => expect(screen.getByText(DEFAULT_MODEL)).toBeTruthy());
  const frame = container.querySelector("iframe")!;
  fireEvent.load(frame);
  frame.contentDocument!.body.innerHTML = "<p>Human draft</p>";
  fireEvent.input(frame.contentDocument!.body);
  expect(writes).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Edit this" },
  });
  fireEvent.click(screen.getByText("Send"));
  await waitFor(() =>
    expect(screen.getByText("Finished", { selector: "p" })).toBeTruthy(),
  );
  if (scenario === "success") {
    expect(writes.map((d) => d.html)).toEqual([
      "<p>Human draft</p>",
      "<p>Assistant edit</p>",
    ]);
    expect(writes.map((d) => d.revision)).toEqual([1, 2]);
    const [saved] = loadDocs(localStorage);
    expect(undo(saved).html).toBe("<p>Human draft</p>");
    expect(undo(undo(saved)).html).toBe(initial.html);
    expect(screen.getByRole("status").textContent).toBe("Saved");
  } else if (scenario === "entities") {
    const [saved] = loadDocs(localStorage);
    expect(saved.html).toBe("<p>&mdash; &ndash; &rarr; &nbsp; &amp; γ</p>");
    expect(writes.map((d) => d.revision)).toEqual([1, 2]);
    expect(undo(saved).html).toBe("<p>Human draft</p>");
  } else if (scenario === "unchanged") {
    expect(writes).toHaveLength(2);
    expect(writes.map((d) => d.revision)).toEqual([1, 1]);
    expect(writes[1].history).toHaveLength(1);
  } else if (scenario === "after failure") {
    expect(writes.map((d) => d.html)).toEqual(["<p>Human draft</p>"]);
    expect(frame.srcdoc).toContain("Assistant edit");
    expect(screen.getByRole("status").textContent).toBe("Unsaved changes");
    fireEvent.click(screen.getByText("Save"));
    const [saved] = loadDocs(localStorage);
    expect(saved.html).toBe("<p>Assistant edit</p>");
    expect(saved.revision).toBe(2);
    expect(undo(saved).html).toBe("<p>Human draft</p>");
  } else {
    expect(writes).toHaveLength(0);
    expect(frame.contentDocument!.body.innerHTML).toBe("<p>Human draft</p>");
    expect(loadDocs(localStorage)[0].html).toBe(initial.html);
    expect(screen.getByRole("status").textContent).toBe("Unsaved changes");
  }
});

function seedRevisions() {
  const first = {
    ...createDoc(),
    title: "First",
    html: "<p>First</p>",
    css: "p { color: red }",
  };
  const second = saveDoc(
    {
      ...first,
      title: "Second",
      html: "<p>Second</p>",
      css: "p { color: blue }",
      version: 1,
    },
    first,
  );
  const third = saveDoc(
    {
      ...second,
      title: "Third",
      html: "<p>Third</p>",
      css: "p { color: green }",
      version: 2,
    },
    second,
  );
  localStorage.setItem(STORAGE_KEY, JSON.stringify([third]));
  return { first, second, third };
}
it("preserves saved revision history without showing an Undo button", () => {
  const { third } = seedRevisions();
  render(<App />);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "Third",
  );
  expect(loadDocs(localStorage)[0]).toEqual(third);
});

it("loads and saves older revisions while retaining newer versions across reload", () => {
  const { third } = seedRevisions();
  const { unmount } = render(<App />);
  fireEvent.change(screen.getByLabelText("Saved revisions"), {
    target: { value: "0" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Load revision" }));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "First",
  );
  const source =
    screen.getByTitle<HTMLIFrameElement>("Editable document").srcdoc;
  expect(source).toContain("<p>First</p>");
  expect(source).toContain("color: red");
  expect(loadDocs(localStorage)[0]).toEqual(third);
  expect(screen.getByRole("status").textContent).toBe("Unsaved changes");
  fireEvent.click(screen.getByText("Save"));
  const [saved] = loadDocs(localStorage);
  expect(saved.revision).toBe(3);
  expect(saved.history).toHaveLength(3);
  expect(saved.version).toBeGreaterThan(third.version);
  unmount();
  render(<App />);
  fireEvent.change(screen.getByLabelText("Saved revisions"), {
    target: { value: "2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Load revision" }));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "Third",
  );
  expect(
    screen.getByTitle<HTMLIFrameElement>("Editable document").srcdoc,
  ).toContain("color: green");
  expect(loadDocs(localStorage)[0].title).toBe("First");
});
it("confirms before replacing a draft and can return to the latest saved revision", () => {
  seedRevisions();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<App />);
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "Pending draft" },
  });
  fireEvent.change(screen.getByLabelText("Saved revisions"), {
    target: { value: "0" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Load revision" }));
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "Pending draft",
  );
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Load revision" }));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "First",
  );
  fireEvent.change(screen.getByLabelText("Saved revisions"), {
    target: { value: "2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Load revision" }));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "Third",
  );
  expect(screen.getByRole("status").textContent).toBe("Saved");
  fireEvent.click(screen.getByText("+ New document"));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Load revision" })
      .disabled,
  ).toBe(true);
});

it("interleaves concise activity with streamed messages across tool cycles and turns", async () => {
  const response = (chunks: unknown[]) =>
    new Response(
      chunks.map((chunk) => JSON.stringify(chunk)).join("\n") + "\n",
    );
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ model: DEFAULT_MODEL, contextCapacity: 65536 }),
        ),
      )
      .mockResolvedValueOnce(
        response([
          { message: { thinking: "Private" } },
          { message: { thinking: " thinking fragments" } },
          { message: { content: "I’ll " } },
          { message: { content: "read it." } },
          {
            message: {
              tool_calls: [
                {
                  function: {
                    name: "read_doc",
                    arguments: { source: "html", start: 1, end: 2 },
                  },
                },
              ],
            },
          },
          { done: true, prompt_eval_count: 20, eval_count: 8 },
        ]),
      )
      .mockResolvedValueOnce(
        response([
          { message: { content: "**All " } },
          { message: { content: "done**" } },
          { done: true, prompt_eval_count: 40, eval_count: 2 },
        ]),
      )
      .mockResolvedValueOnce(
        response([{ message: { content: "Next answer" } }, { done: true }]),
      ),
  );
  const { container } = render(<App />);
  await waitFor(() => expect(screen.getByText(DEFAULT_MODEL)).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "First question" },
  });
  fireEvent.click(screen.getByText("Send"));
  await waitFor(() =>
    expect(screen.getByText("All done").tagName).toBe("STRONG"),
  );
  const transcript = container.querySelector(".transcript")!;
  expect(
    Array.from(transcript.children).map((el) =>
      el.textContent?.split("Arguments")[0].trim(),
    ),
  ).toEqual([
    "YouFirst question",
    "Working on your request…",
    "AssistantI’ll read it.",
    "Read HTML lines 1–2 · complete",
    "Working on your request…",
    "AssistantAll done",
  ]);
  expect(transcript.querySelectorAll("details")).toHaveLength(1);
  const details = transcript.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(details.textContent).toContain('"source": "html"');
  expect(details.textContent).toContain("Result");
  expect(transcript.textContent).not.toContain("Private");
  expect(transcript.textContent).not.toContain("thinking fragments");
  expect(screen.getByText("Context: 42 / 65,536 tokens (0%)")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Next question" },
  });
  fireEvent.click(screen.getByText("Send"));
  await waitFor(() => expect(screen.getByText("Next answer")).toBeTruthy());
  expect(
    Array.from(transcript.children)
      .slice(-3)
      .map((el) => el.textContent?.trim()),
  ).toEqual([
    "YouNext question",
    "Working on your request…",
    "AssistantNext answer",
  ]);
  fireEvent.click(screen.getByText("New chat"));
  expect(transcript.querySelectorAll("article, .activity")).toHaveLength(0);
});

it("retains partial responses and places stream errors after them", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ model: DEFAULT_MODEL, contextCapacity: 65536 }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: { content: "Partial response" } }) + "\n",
        ),
      ),
  );
  const { container } = render(<App />);
  await waitFor(() => expect(screen.getByText(DEFAULT_MODEL)).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Help" },
  });
  fireEvent.click(screen.getByText("Send"));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toContain(
      "Stream interrupted",
    ),
  );
  const entries = container.querySelector(".transcript")!.children;
  expect(entries[2].textContent).toContain("Partial response");
  expect(entries[3].textContent).toContain("Stream interrupted");
});

it("adjusts document zoom without reloading or saving view settings into the document", () => {
  const initial = { ...createDoc(), html: "<p>Original</p>" };
  localStorage.setItem(STORAGE_KEY, JSON.stringify([initial]));
  render(<App />);
  const frame = screen.getByTitle<HTMLIFrameElement>("Editable document");
  fireEvent.load(frame);
  const body = frame.contentDocument!.body;
  body.innerHTML = "<p>Unsaved writing</p>";
  fireEvent.input(body);
  const source = frame.srcdoc;
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(screen.getByLabelText<HTMLSelectElement>("Zoom level").value).toBe(
    "125",
  );
  expect(frame.contentDocument!.documentElement.style.zoom).toBe("1.25");
  expect(frame.srcdoc).toBe(source);
  expect(frame.contentDocument!.body).toBe(body);
  expect(body.innerHTML).toBe("<p>Unsaved writing</p>");
  expect(loadDocs(localStorage)[0]).toEqual(initial);
  fireEvent.change(screen.getByLabelText("Zoom level"), {
    target: { value: "50" },
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Zoom out" })
      .disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Zoom level"), {
    target: { value: "200" },
  });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Zoom in" }).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
  expect(screen.getByLabelText<HTMLSelectElement>("Zoom level").value).toBe(
    "175",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const saved = loadDocs(localStorage)[0];
  expect(saved.html).toBe("<p>Unsaved writing</p>");
  expect(saved.css).toBe(initial.css);
  expect(saved.revision).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "+ New document" }));
  fireEvent.load(frame);
  expect(frame.contentDocument!.documentElement.style.zoom).toBe("1.75");
  fireEvent.change(screen.getByLabelText("Zoom level"), {
    target: { value: "100" },
  });
  expect(frame.contentDocument!.documentElement.style.zoom).toBe("1");
});
