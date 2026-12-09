// @vitest-environment jsdom
import React from "react";
import { it, expect, vi, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
} from "@testing-library/react";
import App, { DEFAULT_MODEL } from "../src/App";
import { STORAGE_KEY } from "../src/documents";
import { clean, frameSource, exportSource, importSource } from "../src/files";
import JSZip from "jszip";
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});
it("creates and renames multiple browser documents and deletes files", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  render(<App />);
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "First" },
  });
  fireEvent.click(screen.getByText("+ New document"));
  fireEvent.change(screen.getByLabelText("Document title"), {
    target: { value: "Second" },
  });
  expect(
    JSON.parse(localStorage.getItem(STORAGE_KEY)!).map((d: any) => d.title),
  ).toEqual(["First", "Second"]);
  fireEvent.click(screen.getByText("Delete document"));
  expect(screen.getByLabelText<HTMLInputElement>("Document title").value).toBe(
    "First",
  );
  fireEvent.click(screen.getByText("Settings"));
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
it("supports visual edits while agent is active and undo", async () => {
  const { container } = render(<App />);
  const frame = container.querySelector("iframe")!;
  fireEvent.load(frame);
  const body = frame.contentDocument!.body;
  body.innerHTML = "<p>Human typing</p>";
  fireEvent.input(body);
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)[0].html).toBe(
    "<p>Human typing</p>",
  );
  fireEvent.click(screen.getByText("Undo"));
  expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)[0].html).toContain(
    "Untitled",
  );
});
it("renders streamed Markdown, context usage, activity and new chat", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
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
  fireEvent.change(screen.getByLabelText("Message"), {
    target: { value: "Write" },
  });
  fireEvent.click(screen.getByText("Send"));
  await waitFor(() => expect(screen.getByText("Hello").tagName).toBe("STRONG"));
  expect(screen.getByText(/Context: 42/)).toBeTruthy();
  expect(screen.getByText(/Activity/)).toBeTruthy();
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
