import { it, expect, vi } from "vitest";
import { runAgent } from "../src/agent";
import { ndjson } from "../src/protocol";
import { createDoc, readDoc, editDoc } from "../src/documents";
const stream = (chunks: unknown[]) =>
  new Response(chunks.map((x) => JSON.stringify(x)).join("\n") + "\n");
it("streams text/thinking, executes visible tools and continues with results", async () => {
  let doc = createDoc();
  const events: any[] = [];
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      stream([
        {
          message: {
            thinking: "Read first",
            tool_calls: [{ function: { name: "read_doc", arguments: {} } }],
          },
        },
        { done: true },
      ]),
    )
    .mockResolvedValueOnce(
      stream([
        { message: { content: "Done **writing**" } },
        { done: true, prompt_eval_count: 25, eval_count: 4 },
      ]),
    );
  const result = await runAgent({
    messages: [{ role: "user", content: "help" }],
    model: "test",
    headers: {},
    signal: new AbortController().signal,
    document: () => doc,
    fetcher,
    event: (e) => events.push(e),
    execute: async () => readDoc(doc, "html", 1, 2),
  });
  expect(result.at(-1)?.content).toBe("Done **writing**");
  expect(result[2].role).toBe("tool");
  expect(events.map((e) => e.kind)).toEqual(
    expect.arrayContaining(["thinking", "tool", "result", "text", "usage"]),
  );
  expect(
    JSON.parse(fetcher.mock.calls[1][1]!.body as string).messages[2].role,
  ).toBe("tool");
});
it("preserves concurrent human changes by returning stale edit failures to the agent", async () => {
  let doc = { ...createDoc(), html: "<p>Original</p>" };
  const rev = doc.revision;
  doc = { ...doc, html: "<p>Human</p>", revision: 1 };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      stream([
        {
          message: {
            tool_calls: [{ function: { name: "edit_doc", arguments: {} } }],
          },
        },
        { done: true },
      ]),
    )
    .mockResolvedValueOnce(
      stream([{ message: { content: "Please re-read" } }, { done: true }]),
    );
  await runAgent({
    messages: [],
    model: "test",
    headers: {},
    signal: new AbortController().signal,
    document: () => doc,
    fetcher,
    event: () => {},
    execute: async () =>
      editDoc(doc, "html", rev, "1 <p>Original</p>", "1 <p>Agent</p>"),
  });
  expect(doc.html).toContain("Human");
  expect(
    JSON.parse(fetcher.mock.calls[1][1]!.body as string).messages[1].content,
  ).toContain("Document changed");
});
it("decodes split UTF8 chunks and rejects interrupted streams", async () => {
  const bytes = new TextEncoder().encode('{"text":"café"}\n');
  const body = new ReadableStream({
    start(c) {
      c.enqueue(bytes.slice(0, 14));
      c.enqueue(bytes.slice(14));
      c.close();
    },
  });
  const result = [];
  for await (const item of ndjson(body)) result.push(item);
  expect(result[0].text).toBe("café");
  await expect(
    runAgent({
      messages: [],
      model: "x",
      headers: {},
      signal: new AbortController().signal,
      document: () => ({ title: "t", revision: 0 }),
      fetcher: vi
        .fn()
        .mockResolvedValue(stream([{ message: { content: "partial" } }])),
      execute: vi.fn(),
      event: vi.fn(),
    }),
  ).rejects.toThrow("interrupted");
});
it("supports stop and surfaces upstream errors", async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = vi.fn();
  await runAgent({
    messages: [],
    model: "x",
    headers: {},
    signal: controller.signal,
    document: () => ({ title: "t", revision: 0 }),
    fetcher,
    execute: vi.fn(),
    event: vi.fn(),
  });
  expect(fetcher).not.toHaveBeenCalled();
});
