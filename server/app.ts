import express from "express";
import {
  attachmentExtensions,
  parseAttachment,
  type Parser,
} from "./attachments.js";
import path from "node:path";
import { z } from "zod";
import { create, all } from "mathjs";
import { tools, systemPrompt } from "../src/protocol.js";
const math = create(all);
const evaluate = math.evaluate.bind(math);
math.import(
  {
    import: () => {
      throw Error("Unavailable");
    },
    createUnit: () => {
      throw Error("Unavailable");
    },
    evaluate: () => {
      throw Error("Unavailable");
    },
    parse: () => {
      throw Error("Unavailable");
    },
    simplify: () => {
      throw Error("Unavailable");
    },
    derivative: () => {
      throw Error("Unavailable");
    },
  },
  { override: true },
);
export function createApp(
  fetcher: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
  parser: Parser = parseAttachment,
) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "8mb" }));
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.path.startsWith("/api")) res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use((req, res, next) => {
    // The reverse proxy may use an internal Host for the upstream connection.
    // Match Express's trusted-proxy protocol with the original forwarded host,
    // preserving its port (req.hostname omits the port).
    const host =
      req.get("X-Forwarded-Host")?.split(",")[0].trim() || req.get("Host");
    const expectedOrigin = `${req.protocol}://${host}`;
    if (
      req.path.startsWith("/api") &&
      req.headers.origin &&
      req.headers.origin !== expectedOrigin
    ) {
      res.status(403).json({ error: "Origin rejected" });
      return;
    }
    next();
  });
  const auth = () => {
    const key = env.OLLAMA_API_KEY;
    if (typeof key !== "string" || !key)
      throw Error("Set OLLAMA_API_KEY in .env");
    return {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    };
  };
  const model = env.OLLAMA_MODEL?.trim() || "deepseek-v4.1-flash:1017-cloud";
  app.post(
    "/api/attachments",
    express.raw({ type: "application/octet-stream", limit: "10mb" }),
    async (req, res) => {
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      try {
        const name = z.string().min(1).max(255).parse(req.query.name);
        const extension = path.extname(name).toLowerCase();
        if (!attachmentExtensions.has(extension))
          throw Error("Unsupported attachment format.");
        if (!Buffer.isBuffer(req.body) || !req.body.length)
          throw Error("Upload a non-empty file as application/octet-stream.");
        auth();
        const result = await parser(
          req.body,
          extension,
          { ...env, OLLAMA_MODEL: model },
          abort.signal,
        );
        res.json({ name, text: result.text });
      } catch (error) {
        if (!res.destroyed)
          res.status(400).json({ error: (error as Error).message });
      }
    },
  );
  app.get("/api/config", async (_req, res) => {
    try {
      const response = await fetcher("https://ollama.com/api/show", {
        method: "POST",
        headers: auth(),
        body: JSON.stringify({ model }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok)
        throw Error(`Ollama model metadata returned HTTP ${response.status}`);
      const { model_info: info } = await response.json();
      const architecture = info?.["general.architecture"];
      const limits = Object.entries(info || {}).filter(([key]) =>
        key.endsWith(".context_length"),
      );
      const capacity = architecture
        ? info[`${architecture}.context_length`]
        : limits.length === 1
          ? limits[0][1]
          : undefined;
      if (
        typeof capacity !== "number" ||
        !Number.isSafeInteger(capacity) ||
        capacity <= 0
      )
        throw Error("Ollama did not report a context limit for this model");
      res.json({ model, contextCapacity: capacity });
    } catch (error) {
      res.json({
        model,
        contextCapacity: null,
        contextError: (error as Error).message,
      });
    }
  });
  app.post("/api/chat", async (req, res) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      const data = z
        .object({
          messages: z
            .array(
              z.object({
                role: z.enum(["user", "assistant", "tool"]),
                content: z.string(),
                thinking: z.string().optional(),
                tool_name: z.string().optional(),
                tool_calls: z.array(z.any()).optional(),
              }),
            )
            .max(1000),
          title: z.string(),
          revision: z.number().int(),
        })
        .parse(req.body);
      const upstream = await fetcher("https://ollama.com/api/chat", {
        method: "POST",
        headers: auth(),
        signal: abort.signal,
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content: systemPrompt(
                new Date().toISOString(),
                data.title,
                data.revision,
              ),
            },
            ...data.messages,
          ],
          tools,
          stream: true,
        }),
      });
      if (!upstream.ok)
        throw Error(
          `Ollama ${upstream.status}: ${(await upstream.text()).slice(0, 1500)}`,
        );
      if (!upstream.body) throw Error("Empty Ollama response");
      res.type("application/x-ndjson");
      res.flushHeaders();
      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (abort.signal.aborted) break;
          if (!res.write(value))
            await new Promise<void>((resolve) => {
              res.once("drain", resolve);
              res.once("close", resolve);
            });
        }
      } finally {
        reader.releaseLock();
      }
      res.end();
    } catch (e) {
      if (!res.headersSent)
        res.status(400).json({ error: (e as Error).message });
      else res.end(JSON.stringify({ error: (e as Error).message }) + "\n");
    }
  });
  app.post("/api/tool", async (req, res) => {
    try {
      const { name, args } = z
        .object({
          name: z.enum(["web_search", "web_fetch", "math"]),
          args: z.record(z.string(), z.unknown()),
        })
        .parse(req.body);
      if (name === "math") {
        const { expression } = z
          .object({ expression: z.string().min(1).max(500) })
          .parse(args);
        const result = safeMath(expression, evaluate);
        res.json({ result });
        return;
      }
      const body =
        name === "web_search"
          ? z
              .object({
                query: z.string().min(1).max(2000),
                max_results: z.number().int().min(1).max(10).optional(),
              })
              .parse(args)
          : z
              .object({
                url: z
                  .string()
                  .url()
                  .refine((s) => /^https?:/.test(s)),
              })
              .parse(args);
      const response = await fetcher(`https://ollama.com/api/${name}`, {
        method: "POST",
        headers: auth(),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60000),
      });
      if (!response.ok)
        throw Error(
          `Ollama ${response.status}: ${(await response.text()).slice(0, 1000)}`,
        );
      res.json(await response.json());
    } catch (e) {
      res.status(400).json({ error: (e as Error).message });
    }
  });
  app.use(
    "/assets",
    express.static(path.resolve("dist/assets"), {
      immutable: true,
      maxAge: "1y",
      fallthrough: false,
    }),
  );
  app.use(
    express.static(path.resolve("dist"), {
      index: false,
      setHeaders: (res) => res.setHeader("Cache-Control", "no-cache"),
    }),
  );
  app.get("/{*path}", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.resolve("dist/index.html"));
  });
  app.use(
    (
      error: any,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res
        .status(error.status === 413 ? 413 : 400)
        .json({
          error:
            error.status === 413
              ? "File or request is too large (10 MB per attachment)."
              : "Invalid request.",
        });
    },
  );
  return app;
}
import { parse } from "mathjs";
export function safeMath(expression: string, run = evaluate) {
  const node = parse(expression);
  let count = 0;
  node.traverse((n) => {
    if (
      ++count > 100 ||
      ![
        "OperatorNode",
        "ConstantNode",
        "ParenthesisNode",
        "FunctionNode",
        "SymbolNode",
      ].includes(n.type)
    )
      throw Error("Only scalar mathematical expressions are supported");
    if (
      n.type === "SymbolNode" &&
      ![
        "pi",
        "e",
        "tau",
        "sqrt",
        "abs",
        "sin",
        "cos",
        "tan",
        "log",
        "log10",
        "exp",
        "round",
        "floor",
        "ceil",
        "min",
        "max",
      ].includes((n as any).name)
    )
      throw Error("Unsupported symbol");
  });
  const result = run(expression);
  if (typeof result !== "number" || !Number.isFinite(result))
    throw Error("Result must be a finite number");
  return result;
}
