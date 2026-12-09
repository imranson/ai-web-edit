import { it, expect, vi } from "vitest";
import request from "supertest";
import { createApp, safeMath } from "../server/app";
const env = { OLLAMA_API_KEY: "secret" };
const payload = {
  model: "deepseek-v4.1-flash:1017-cloud",
  messages: [{ role: "user", content: "hello" }],
  title: "Doc",
  revision: 0,
};
it("serves health without sign-in and blocks cross-origin requests", async () => {
  const app = createApp(vi.fn(), env);
  const health = await request(app).get("/api/health");
  expect(health.status).toBe(200);
  expect(health.headers["www-authenticate"]).toBeUndefined();
  expect(
    (
      await request(app)
        .post("/api/chat")
        .set("Origin", "https://evil.com")
        .send(payload)
    ).status,
  ).toBe(403);
});
it("accepts the browser origin through development and HTTPS reverse proxies", async () => {
  for (const [host, protocol] of [
    ["localhost:5173", "http"],
    ["writer.example.com", "https"],
  ]) {
    const mock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{"done":true}\n'));
    const app = createApp(mock, env);
    const response = await request(app)
      .post("/api/chat")
      .set("Host", "internal-server:3001")
      .set("X-Forwarded-Host", host)
      .set("X-Forwarded-Proto", protocol)
      .set("Origin", `${protocol}://${host}`)
      .send(payload);
    expect(response.status).toBe(200);
    expect(mock).toHaveBeenCalledOnce();
    const rejected = await request(app)
      .post("/api/chat")
      .set("Host", "internal-server:3001")
      .set("X-Forwarded-Host", host)
      .set("X-Forwarded-Proto", protocol)
      .set("Origin", "https://evil.com")
      .send(payload);
    expect(rejected.status).toBe(403);
    expect(mock).toHaveBeenCalledOnce();
  }
});
it("accepts a direct same-origin request including its port", async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('{"done":true}\n'));
  const response = await request(createApp(mock, env))
    .post("/api/chat")
    .set("Host", "localhost:3001")
    .set("Origin", "http://localhost:3001")
    .send(payload);
  expect(response.status).toBe(200);
});
it("streams chat with fresh datetime, tools and default model preserved", async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response('{"message":{"content":"Hi"}}\n{"done":true}\n'),
    );
  const response = await request(createApp(mock, env))
    .post("/api/chat")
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
      (await request(app).post("/api/tool").send({ name, args })).status,
    ).toBe(200);
    expect(mock.mock.calls.at(-1)![0]).toBe(`https://ollama.com/api/${name}`);
  }
  expect(
    (
      await request(app)
        .post("/api/tool")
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
    (await request(app).post("/api/chat").send(payload)).body.error,
  ).toContain("503");
  expect((await request(app).post("/api/chat").send({})).status).toBe(400);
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

it("serves the app and model config without sign-in and keeps the API key server-side", async () => {
  const mock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        model_info: {
          "general.architecture": "llama",
          "llama.context_length": 131072,
        },
      }),
    ),
  );
  const app = createApp(mock, { ...env, OLLAMA_MODEL: "another-model:cloud" });
  const html = await request(app).get("/");
  expect(html.status).toBe(200);
  expect(html.headers["www-authenticate"]).toBeUndefined();
  const response = await request(app).get("/api/config");
  expect(response.body).toEqual({
    model: "another-model:cloud",
    contextCapacity: 131072,
  });
  expect(mock.mock.calls[0][0]).toBe("https://ollama.com/api/show");
  expect(JSON.parse(mock.mock.calls[0][1]!.body as string)).toEqual({
    model: "another-model:cloud",
  });
  expect(mock.mock.calls[0][1]!.headers).toMatchObject({
    Authorization: "Bearer secret",
  });
});
it("discovers architecture-specific limits for different models and handles missing metadata", async () => {
  for (const [model, architecture, capacity] of [
    ["model-a", "llama", 8192],
    ["model-b", "qwen3", 262144],
  ] as const) {
    const mock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          model_info: {
            "general.architecture": architecture,
            [`${architecture}.context_length`]: capacity,
          },
        }),
      ),
    );
    const response = await request(
      createApp(mock, { ...env, OLLAMA_MODEL: model }),
    ).get("/api/config");
    expect(response.body).toEqual({ model, contextCapacity: capacity });
  }
  for (const upstream of [
    new Response("Unavailable", { status: 503 }),
    new Response(JSON.stringify({ model_info: {} })),
    new Response(
      JSON.stringify({ model_info: { "llama.context_length": -1 } }),
    ),
  ]) {
    const mock = vi.fn<typeof fetch>().mockResolvedValue(upstream);
    const response = await request(createApp(mock, env)).get("/api/config");
    expect(response.body.contextCapacity).toBeNull();
    expect(response.body.contextError).toBeTruthy();
  }
});
it("uses the env model for inference even when the browser submits a different model", async () => {
  const mock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('{"done":true}\n'));
  await request(createApp(mock, { ...env, OLLAMA_MODEL: "configured:cloud" }))
    .post("/api/chat")
    .send(payload);
  expect(JSON.parse(mock.mock.calls[0][1]!.body as string).model).toBe(
    "configured:cloud",
  );
});
