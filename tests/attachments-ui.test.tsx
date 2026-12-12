// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import App from "../src/App";
import { readDocuments, writeDocuments } from "../src/storage";
import { exportSource, importSource } from "../src/files";
import { imageMarkup } from "../src/attachments";
vi.mock("../src/storage", () => ({
  readDocuments: vi.fn(),
  writeDocuments: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(readDocuments).mockResolvedValue([]);
  vi.mocked(writeDocuments).mockResolvedValue();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url === "/api/config")
        return new Response(
          JSON.stringify({ model: "same-model", contextCapacity: 10000 }),
        );
      if (url.startsWith("/api/attachments"))
        return new Response(
          JSON.stringify({ text: "Text and visual description" }),
        );
      return new Response('{"message":{"content":"Done"},"done":true}\n');
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
it("sends parsed attachment context and clears it for a new chat", async () => {
  render(<App />);
  await screen.findByText("same-model");
  fireEvent.change(screen.getByLabelText("Assistant attachments"), {
    target: { files: [new File(["data"], "scan.png", { type: "image/png" })] },
  });
  fireEvent.click(screen.getByText("Send"));
  await screen.findByText("Done");
  const calls = vi.mocked(fetch).mock.calls;
  const chat = calls.find(([url]) => url === "/api/chat")!;
  expect(JSON.parse(chat[1]!.body as string).messages[0].content).toContain(
    "Text and visual description",
  );
  expect(screen.queryByLabelText("Remove scan.png")).toBeNull();
  fireEvent.click(screen.getByText("New chat"));
  expect(screen.queryByText("Done")).toBeNull();
});
it("keeps failed attachments available to retry and never sends incomplete context", async () => {
  render(<App />);
  await screen.findByText("same-model");
  vi.mocked(fetch).mockResolvedValue(
    new Response(JSON.stringify({ error: "Vision unavailable" }), {
      status: 400,
    }),
  );
  fireEvent.change(screen.getByLabelText("Assistant attachments"), {
    target: { files: [new File(["data"], "scan.png")] },
  });
  fireEvent.click(screen.getByText("Send"));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Remove scan.png")).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/chat")).toBe(
    false,
  );
});
it("inserts an embedded image, saves it, and preserves it in source ZIP round trips", async () => {
  render(<App />);
  await screen.findByText("same-model");
  const frame = screen.getByTitle<HTMLIFrameElement>("Editable document");
  fireEvent.load(frame);
  frame.contentDocument!.body.innerHTML = "<p>Before</p>";
  fireEvent.click(screen.getByText("Insert images"));
  const file = new File(["image bytes"], 'Picture "one".png', {
    type: "image/png",
  });
  fireEvent.change(screen.getByLabelText("Document images"), {
    target: { files: [file] },
  });
  await waitFor(() =>
    expect(frame.contentDocument!.querySelector("img")?.src).toContain(
      "data:image/png;base64,",
    ),
  );
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(writeDocuments).toHaveBeenCalled());
  const doc = vi.mocked(writeDocuments).mock.calls.at(-1)![1][0];
  expect(doc.html).toContain("<p>Before</p>");
  expect(doc.html).toContain("data:image/png;base64,");
  const zip = await exportSource(doc);
  const imported = await importSource(new File([zip], "doc.zip"));
  expect(imported.html).toBe(doc.html);
  await expect(
    imageMarkup(new File(["svg"], "a.svg", { type: "image/svg+xml" })),
  ).rejects.toThrow("PNG");
});

it("stops attachment conversion and retains the queued file for retry", async () => {
  render(<App />);
  await screen.findByText("same-model");
  vi.mocked(fetch).mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      }),
  );
  fireEvent.change(screen.getByLabelText("Assistant attachments"), {
    target: { files: [new File(["data"], "scan.pdf")] },
  });
  fireEvent.click(screen.getByText("Send"));
  await screen.findByText("Reading scan.pdf…");
  fireEvent.click(screen.getByText("Stop"));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Remove scan.pdf")).toBeTruthy();
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/chat")).toBe(
    false,
  );
  fireEvent.click(screen.getByLabelText("Remove scan.pdf"));
  expect(screen.queryByLabelText("Remove scan.pdf")).toBeNull();
});

it.each([false, true])(
  "assistant inserts and saves the original attached image (OCR failure: %s)",
  async (ocrFailure) => {
    render(<App />);
    await screen.findByText("same-model");
    let imageId = "";
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).startsWith("/api/attachments"))
        return new Response(
          JSON.stringify(
            ocrFailure
              ? { error: "Vision unavailable" }
              : { text: "A landscape" },
          ),
          { status: ocrFailure ? 400 : 200 },
        );
      const body = JSON.parse(init!.body as string);
      const last = body.messages.at(-1);
      let call;
      if (last.role === "user") {
        imageId ||= last.content.match(/"imageId":"([^"]+)"/)[1];
        expect(last.content).not.toContain("data:image");
        if (ocrFailure && last.content.includes("imageId"))
          expect(last.content).toContain("Image analysis unavailable");
        call = {
          name: "read_doc",
          arguments: { source: "html", start: 1, end: 200 },
        };
      } else if (last.tool_name === "read_doc") {
        const read = JSON.parse(last.content);
        call = {
          name: "insert_image",
          arguments: {
            imageId,
            revision: read.revision,
            afterLine: 1,
            alt: "Attached photograph",
            caption: "My photo",
          },
        };
      }
      return new Response(
        JSON.stringify({
          message: call
            ? { tool_calls: [{ function: call }] }
            : { content: "Image placed." },
          done: true,
        }) + "\n",
      );
    });
    fireEvent.change(screen.getByLabelText("Assistant attachments"), {
      target: {
        files: [
          new File(["original bytes"], "photo.png", { type: "image/png" }),
        ],
      },
    });
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Put this image below the heading" },
    });
    fireEvent.click(screen.getByText("Send"));
    await screen.findByText("Image placed.");
    let saved = vi.mocked(writeDocuments).mock.calls.at(-1)![1][0];
    expect(saved.html.split("\n")[1]).toContain("<figure>");
    expect(saved.html).toContain(btoa("original bytes"));
    expect(saved.html).toContain("<figcaption>My photo</figcaption>");
    expect(saved.history.length).toBeGreaterThan(0);
    // Reuse the original across turns without another upload.
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Add it again" },
    });
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() =>
      expect(screen.getAllByText("Image placed.")).toHaveLength(2),
    );
    saved = vi.mocked(writeDocuments).mock.calls.at(-1)![1][0];
    expect(saved.html.match(/<img /g)).toHaveLength(2);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) =>
          String(url).startsWith("/api/attachments"),
        ),
    ).toHaveLength(1);
    // New chat releases the originals, so stale IDs cannot insert images.
    const saveCount = vi.mocked(writeDocuments).mock.calls.length;
    fireEvent.click(screen.getByText("New chat"));
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Add it again" },
    });
    fireEvent.click(screen.getByText("Send"));
    await screen.findByText("Image placed.");
    expect(vi.mocked(writeDocuments).mock.calls).toHaveLength(saveCount);
    const finalRequest = vi.mocked(fetch).mock.calls.at(-1)!;
    expect(
      JSON.parse(finalRequest[1]!.body as string).messages.at(-1).content,
    ).toContain("Image is unavailable");
  },
);

it("inserts multiple images in order as one draft and rejects invalid batches atomically", async () => {
  render(<App />);
  await screen.findByText("same-model");
  const frame = screen.getByTitle<HTMLIFrameElement>("Editable document");
  fireEvent.load(frame);
  frame.contentDocument!.body.innerHTML = "<p>Before</p>";
  const input = screen.getByLabelText<HTMLInputElement>("Document images");
  expect(input.multiple).toBe(true);
  fireEvent.click(screen.getByText("Insert images"));
  fireEvent.change(input, {
    target: {
      files: [
        new File(["first"], "first.png", { type: "image/png" }),
        new File(["second"], "second.jpg", { type: "image/jpeg" }),
      ],
    },
  });
  await waitFor(() =>
    expect(frame.contentDocument!.querySelectorAll("img")).toHaveLength(2),
  );
  expect(
    Array.from(
      frame.contentDocument!.querySelectorAll("img"),
      (image) => image.alt,
    ),
  ).toEqual(["first", "second"]);
  expect(writeDocuments).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Save"));
  await waitFor(() => expect(writeDocuments).toHaveBeenCalledOnce());
  const before = frame.contentDocument!.body.innerHTML;
  fireEvent.click(screen.getByText("Insert images"));
  fireEvent.change(input, {
    target: {
      files: [
        new File(["third"], "third.png", { type: "image/png" }),
        new File(["invalid"], "bad.svg", { type: "image/svg+xml" }),
      ],
    },
  });
  await screen.findByRole("alert");
  expect(frame.contentDocument!.body.innerHTML).toBe(before);
});

it("allows document images above the old 2 MB limit and enforces the shared 10 MB limit", async () => {
  const largerImage = new File(
    [new Uint8Array(2 * 1024 * 1024 + 1)],
    "large.png",
    { type: "image/png" },
  );
  expect(await imageMarkup(largerImage)).toContain("data:image/png;base64,");
  const oversizedImage = new File(
    [new Uint8Array(10 * 1024 * 1024 + 1)],
    "too-large.png",
    { type: "image/png" },
  );
  await expect(imageMarkup(oversizedImage)).rejects.toThrow("10 MB");
});
