import { spawn } from "node:child_process";
import path from "node:path";
import { existsSync } from "node:fs";

export const attachmentExtensions = new Set([
  ".pdf",
  ".docx",
  ".pptx",
  ".xlsx",
  ".xls",
  ".csv",
  ".tsv",
  ".txt",
  ".md",
  ".html",
  ".htm",
  ".json",
  ".xml",
  ".epub",
  ".msg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".tiff",
  ".tif",
]);
export type Parser = (
  data: Buffer,
  extension: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) => Promise<{ text: string }>;

export const parseAttachment: Parser = (data, extension, env, signal) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      env.MARKITDOWN_PYTHON ||
        (existsSync(".venv/bin/python")
          ? path.resolve(".venv/bin/python")
          : "python3"),
      [path.resolve("scripts/parse_document.py"), extension],
      {
        env: { ...process.env, ...env },
        signal,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let output = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(Error("Document parsing timed out. Try a smaller file."));
    }, 180000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (Buffer.byteLength(output) > 2 * 1024 * 1024) {
        child.kill("SIGKILL");
        reject(Error("Parser output is too large."));
      }
    });
    // Drain diagnostics without exposing credentials or source content.
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("error", () => {
      clearTimeout(timer);
      reject(
        Error(
          signal.aborted
            ? "Parsing stopped."
            : "Unable to start document parser. Install requirements.txt and configure MARKITDOWN_PYTHON.",
        ),
      );
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(output);
        if (code !== 0 || result.error)
          throw Error(result.error || "Document parsing failed.");
        if (
          typeof result.text !== "string" ||
          !result.text.trim() ||
          result.text.length > 200000
        )
          throw Error("Invalid parser result.");
        resolve({ text: result.text });
      } catch (error) {
        reject(
          error instanceof SyntaxError
            ? Error("Document parser returned an invalid response.")
            : error,
        );
      }
    });
    child.stdin.end(data);
  });
