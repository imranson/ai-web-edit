import { it, expect, vi } from "vitest";
import request from "supertest";
import { createApp, safeMath } from "../server/app";
const env = { APP_PASSWORD: "pass", OLLAMA_API_KEY: "secret" };
const payload = {
  model: "deepseek-v4.1-flash:1017-cloud",
  messages: [{ role: "user", content: "hello" }],
  title: "Doc",
  revision: 0,
};
it("health and password protect the server key; blocks cross-origin requests", async () => {
  const app = createApp(vi.fn(), env);
  expect((await request(app).get("/api/health")).status).toBe(200);
  expect((await request(app).post("/api/chat").send(payload)).status).toBe(401);
  expect(
    (
      await request(app)
        .post("/api/chat")
        .set("Origin", "https://evil.com")
        .send(payload)
    ).status,
  ).toBe(403);
  expect(
    (
      await request(createApp(vi.fn(), { OLLAMA_API_KEY: "secret" }))
        .post("/api/chat")
        .send(payload)
    ).status,
  ).toBe(503);
});
it("streams chat with fresh datetime, tools and default model preserved", async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response('{"message":{"content":"Hi"}}\n{"done":true}\n'),
    );
  const response = await request(createApp(mock, env))
    .post("/api/chat")
    .set("x-app-password", "pass")
    .send(payload);
  expect(response.status).toBe(200);
  expect(response.text).toContain("Hi");
  const body = JSON.parse(mock.mock.calls[0][1]!.body as string);
  expect(body.stream).toBe(true);
  expect(body.model).toBe(payload.model);
  expect(body.messages[0].content).toMatch(/Current UTC datetime: \d{4}-/);
  expect(body.tools).toHaveLength(7);
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(mock.mock.calls[0][1]!.headers).toMatchObject({
    Authorization: "Bearer secret",
  });
});
it("forwards both Ollama web tools and validates arguments", async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => new Response('{"results":[]}'));
  const app = createApp(mock, env);
  for (const [name, args] of [
    ["web_search", { query: "test", max_results: 3 }],
    ["web_fetch", { url: "https://example.com" }],
  ] as const) {
    expect(
      (
        await request(app)
          .post("/api/tool")
          .set("x-app-password", "pass")
          .send({ name, args })
      ).status,
    ).toBe(200);
    expect(mock.mock.calls.at(-1)![0]).toBe(`https://ollama.com/api/${name}`);
  }
  expect(
    (
      await request(app)
        .post("/api/tool")
        .set("x-app-password", "pass")
        .send({ name: "web_fetch", args: { url: "file:///etc/passwd" } })
    ).status,
  ).toBe(400);
});
it("evaluates safe math and rejects assignment, costly and unknown functions", async () => {
  expect(safeMath("sqrt(81) + 2^3")).toBe(17);
  for (const s of [
    "x=2",
    'import("x")',
    "range(1,1000000000)",
    "factorial(999999999)",
    "1/0",
    "[1,2]",
  ])
    expect(() => safeMath(s)).toThrow();
  const response = await request(createApp(vi.fn(), {}))
    .post("/api/tool")
    .send({ name: "math", args: { expression: "3*7" } });
  expect(response.body.result).toBe(21);
});
it("reports upstream failures and invalid chat bodies", async () => {
  const app = createApp(
    vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("unavailable", { status: 503 })),
    env,
  );
  expect(
    (
      await request(app)
        .post("/api/chat")
        .set("x-app-password", "pass")
        .send(payload)
    ).body.error,
  ).toContain("503");
  expect(
    (
      await request(app)
        .post("/api/chat")
        .set("x-app-password", "pass")
        .send({})
    ).status,
  ).toBe(400);
});
it("serves HTML with revalidation and hashed assets with immutable caching", async () => {
  const app = createApp(vi.fn(), {});
  const html = await request(app).get("/");
  expect(html.headers["cache-control"]).toBe("no-cache");
  const { readdir } = await import("node:fs/promises");
  const asset = (await readdir("dist/assets")).find((f) => f.endsWith(".js"))!;
  expect(
    (await request(app).get("/assets/" + asset)).headers["cache-control"],
  ).toContain("immutable");
});
