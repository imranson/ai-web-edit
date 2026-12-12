"""Convert one temporary upload; stdout is reserved for the JSON result."""
import contextlib
import json
import os
import sys
import signal
import tempfile
from pathlib import Path


def main():
    from markitdown import MarkItDown
    import markitdown_ocr  # Fail explicitly when the required plugin is absent.
    from openai import OpenAI

    client = OpenAI(
        base_url="https://ollama.com/v1",
        api_key=os.environ["OLLAMA_API_KEY"],
        timeout=90,
        max_retries=0,
    )
    # Converters can swallow vision errors. Never label incomplete OCR a success.
    failures = []
    create = client.chat.completions.create

    def checked_create(*args, **kwargs):
        try:
            return create(*args, **kwargs)
        except Exception:
            failures.append(True)
            raise

    client.chat.completions.create = checked_create
    converter = MarkItDown(
        enable_plugins=True,
        llm_client=client,
        llm_model=os.environ["OLLAMA_MODEL"],
        llm_prompt="Transcribe all visible text and tables accurately. Describe the image, its layout, charts, and relevant visual details. Distinguish observations from uncertainty.",
    )
    data = sys.stdin.buffer.read(10 * 1024 * 1024 + 1)
    if not data or len(data) > 10 * 1024 * 1024:
        raise ValueError("File must be between 1 byte and 10 MB.")
    with tempfile.TemporaryDirectory(prefix="writer-parse-") as directory:
        source = Path(directory) / ("upload" + sys.argv[1])
        source.write_bytes(data)
        with contextlib.redirect_stdout(sys.stderr):
            result = converter.convert(str(source))
        if failures:
            raise ValueError("Image reasoning/OCR failed with the configured Ollama model. Check that it supports vision and is available; no alternate model was used.")
        text = result.text_content.strip()
        if not text:
            raise ValueError("No readable content was extracted from this file.")
        if len(text) > 200000:
            raise ValueError("Extracted content exceeds 200,000 characters. Split the document into smaller files.")
        print(json.dumps({"text": text}))


if __name__ == "__main__":
    def stop(_signum, _frame):
        raise SystemExit(1)

    signal.signal(signal.SIGTERM, stop)
    try:
        main()
    except ImportError:
        print(json.dumps({"error": "Document parser is unavailable. Install requirements.txt in the server's Python environment."}))
        sys.exit(1)
    except ValueError as error:
        print(json.dumps({"error": str(error)}))
        sys.exit(1)
    except Exception:
        print(json.dumps({"error": "Document conversion failed. The file may be damaged, unsupported, or require vision unavailable on the configured Ollama model."}))
        sys.exit(1)
