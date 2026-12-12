import { expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../server/app";

it("parses uploaded bytes with the same server model and preserves the filename", async () => {
  const parser = vi.fn().mockResolvedValue({ text: "# Parsed document" });
  const app = createApp(
    vi.fn(),
    { OLLAMA_API_KEY: "secret", OLLAMA_MODEL: "same-model" },
    parser,
  );
  const response = await request(app)
    .post("/api/attachments?name=Report.PDF")
    .set("Content-Type", "application/octet-stream")
    .send(Buffer.from("pdf bytes"));
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    name: "Report.PDF",
    text: "# Parsed document",
  });
  expect(parser.mock.calls[0][0].toString()).toBe("pdf bytes");
  expect(parser.mock.calls[0][1]).toBe(".pdf");
  expect(parser.mock.calls[0][2].OLLAMA_MODEL).toBe("same-model");
  expect(response.text).not.toContain("secret");
});

it("rejects unsupported, empty, oversized and cross-origin uploads before parsing", async () => {
  const parser = vi.fn();
  const app = createApp(vi.fn(), { OLLAMA_API_KEY: "secret" }, parser);
  for (const [name, bytes, status] of [
    ["a.exe", Buffer.from("bad"), 400],
    ["a.pdf", Buffer.alloc(0), 400],
    ["a.pdf", Buffer.alloc(10 * 1024 * 1024 + 1), 413],
  ] as const) {
    const response = await request(app)
      .post(`/api/attachments?name=${name}`)
      .set("Content-Type", "application/octet-stream")
      .send(bytes);
    expect(response.status).toBe(status);
    expect(response.body.error).toBeTruthy();
  }
  expect(
    (
      await request(app)
        .post("/api/attachments?name=a.png")
        .set("Origin", "https://evil.test")
        .set("Content-Type", "application/octet-stream")
        .send(Buffer.from("image"))
    ).status,
  ).toBe(403);
  expect(parser).not.toHaveBeenCalled();
});

it("reports OCR failures without substituting models", async () => {
  const parser = vi.fn().mockRejectedValue(Error("Vision unsupported"));
  const response = await request(
    createApp(vi.fn(), { OLLAMA_API_KEY: "secret" }, parser),
  )
    .post("/api/attachments?name=a.png")
    .set("Content-Type", "application/octet-stream")
    .send(Buffer.from("image"));
  expect(response.status).toBe(400);
  expect(response.body.error).toBe("Vision unsupported");
  expect(parser.mock.calls[0][2].OLLAMA_MODEL).toBe(
    "deepseek-v4.1-flash:1017-cloud",
  );
});
