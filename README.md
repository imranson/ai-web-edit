# Writer

General purpose TypeScript writing app for Ollama Cloud. React + Vite frontend, Express server; documents and their revision history live in the current browser's local storage. No server database or document account system is needed. Browser profiles isolate users; clearing browser storage removes their files. Chats are held in memory and reset on reload. Server credentials and the model are configured through environment variables. The UI explains which content is sent to Ollama.

## Run

Requires Node 22.19+ (use Node 22 on Railway) and Python 3.10+ for document parsing.

```sh
npm ci
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env
# Set OLLAMA_API_KEY in .env.
npm run dev
```

Open http://localhost:5173. The server automatically loads `.env` on startup; existing process environment variables take precedence. Set `OLLAMA_API_KEY` and optionally `OLLAMA_MODEL` and `PORT` (see `.env.example`). Credentials remain on the server. Restart the server after changing configuration. If you change `PORT` for development, also update Vite's API proxy target.

```sh
npm run build
npm start
```

Production listens on `0.0.0.0:$PORT` (3001 by default), serving frontend and API together. Default model is exactly `deepseek-v4.1-flash:1017-cloud`; set `OLLAMA_MODEL` in `.env` if your Ollama account does not provide that model. There is no silent fallback. Live model availability and inference require a valid Ollama key.

## Railway

Deploy this repository as a Railway service. `railway.json` supplies the build, start command, health check, and restart policy. Set `NIXPACKS_NODE_VERSION=22`. Set `OLLAMA_API_KEY`; optionally set `OLLAMA_MODEL`. Railway provides `PORT` and HTTPS. No volume or database is required. Deployment has been prepared locally; this repository does not contain Railway credentials or a deployed service.

`nixpacks.toml` uses only the Node provider and adds Python 3.12 plus its native libraries to the same setup phase. This keeps Node, Python, and the C++ runtime on the same Nixpkgs archive, avoiding the `CXXABI_1.3.15` failure caused by the separate Python provider loading an older `libstdc++`. Python dependencies are installed once in `/app/.venv`, selected through `MARKITDOWN_PYTHON`. Nixpacks runs `npm ci` in its install phase; the build command runs only `npm run build`. Repeating `npm ci` during the build tries to remove Nixpacks' mounted `node_modules/.cache` directory and fails with `EBUSY`.

HTML uses `Cache-Control: no-cache` so every visit revalidates it. Content-hashed JS/CSS assets use one-year immutable caching. Missing assets return an error rather than the SPA HTML. There is no service worker to retain an obsolete app shell.

## Editing and tools

The visual document is a sandboxed editable iframe. Use the toolbar’s − / + buttons or percentage selector to zoom from 50% to 200%. Zoom applies only to the viewer; saved source, exports, and printing keep their original scale. HTML body markup and CSS are the source of truth. Typing, formatting, title changes, and imports remain in memory until you click Save or press Ctrl/Cmd+S. Each valid assistant edit automatically saves pending changes before applying the edit, then saves the edited result using diffs. If the first save fails, the edit is blocked; if the final save fails, the edited draft remains available for a manual save. Switching documents preserves drafts; reloading discards unsaved changes after a browser warning. Saving commits one revision containing reverse diffs of the changed HTML, CSS, and title spans, retaining the latest 100 diffs per document. Unchanged saves create no revision, including assistant save checkpoints. Existing snapshot histories are migrated on load. Use Saved revisions and Load revision in the toolbar to load an earlier saved title, HTML, and CSS as a draft. Confirm before replacing unsaved changes. Save the loaded draft to create a new revision while retaining newer history (within the 100-diff limit); choose the latest revision to return to it. A separate working version invalidates pending assistant edits whenever source changes, including before saving.

The agent is a streaming tool loop with detailed tool descriptions and editing guidance. Its prompt explains the visual editor, browser storage and saving, source ZIP export, and browser PDF / Print workflow. Before substantial layout work, it must state the intended output medium and consequential assumptions. Unless the user or existing document establishes otherwise, slides default to 16:9 at 1280 × 720 CSS pixels with one slide per printed page; prose for print defaults to A4, or Letter when established by context. Print layouts must declare page size explicitly and account for margins, pagination, and overflow. The agent can inspect source but cannot see rendered pages or exported PDFs, so it must distinguish source checks from visual verification and direct the user to check exported page count, dimensions, and clipping. These are model instructions, not an export validator or a guarantee of browser pagination.

The prompt asks for concise answers by default, short progress updates, and brief edit summaries that retain essential assumptions, checks, and limitations. It expands when requested or needed to explain the task. It explains static HTML limitations, CSS specificity, exact numbered payloads, and recovery from rejected edits. Each model request includes fresh UTC time, title, and the shared HTML/CSS working revision, and the datetime tool can query time explicitly. Document contents are read on demand, not injected wholesale into every prompt. Chat shows messages and concise activity in chronological order. Streamed text is combined into one response, and thinking fragments are omitted. Tool actions show their status inline with expandable arguments and results; errors stay in the timeline and token usage appears in the context meter. This displays activity returned by the provider; it cannot show hidden provider internals. Stop aborts inference and pending network tools; completed edits are retained.

- `read_doc`: HTML or CSS, inclusive numbered line ranges, maximum 200 lines per call.
- `find_doc`: safe RE2 regex search, supports i/m/s flags and patterns spanning lines, range, context (up to 10), and result limit (up to 100). RE2 intentionally excludes backreferences and lookbehind, preventing catastrophic backtracking.
- `edit_doc`: one atomic exact replacement, requiring the current working revision and numbered old/new lines. Both sides use `lineNumber contents`, including a trailing space for a blank source line. The old text must match precisely. New numbering starts at the first old line and must remain consecutive without gaps or duplicates. Empty replacement deletes; insertions include an unchanged anchor in both sides. Validation errors identify malformed rows or expected line numbers, and mismatches direct the model to re-read the actual source. Validation rejection changes nothing. HTML and CSS share a working revision; an edit to either invalidates earlier revisions. Safe HTML entities and Unicode are accepted; the active-content check compares DOM serialization so harmless entity normalization is not treated as unsafe markup. Scripts, event handlers, forms, embeds, and external stylesheets remain rejected.
- `insert_image`: embeds an attached image by its chat-local image ID after a specified HTML line, with the current working revision, alt text, and optional caption. It saves before and after the edit, like `edit_doc`, and rejects stale revisions or missing images. Original bytes stay in the browser and are not included in tool arguments.
- `math`: finite scalar arithmetic and common mathematical functions, without evaluation of arbitrary JavaScript, assignments, imports, or matrices.
- `web_search` and `web_fetch`: Ollama's authenticated hosted endpoints, with errors visible in activity.

Example edit arguments:

```json
{
  "source": "html",
  "revision": 2,
  "oldLines": "4 <p>Original.</p>",
  "newLines": "4 <p>Revised.</p>\n5 <p>Added.</p>"
}
```

Context usage comes from Ollama's latest prompt/output counts. Capacity is fetched for `OLLAMA_MODEL` from `https://ollama.com/api/show`, using the model architecture's `context_length` metadata. If metadata is unavailable, the UI reports that and omits the percentage and capacity bar; it never substitutes a fixed limit. Start New chat to reset conversation context. History is not automatically truncated or summarized.

The header has independent sidebar and chat toggles. Collapsing a panel preserves chat, drafts, and any running request, and gives the document more room. Document deletion and Clear all files are in the sidebar.

## Files and PDF

Export source downloads one ZIP containing `document.html` and `styles.css`. Import source accepts the same ZIP in one file selection and creates a document. External stylesheets and active HTML (scripts, forms, embeds, etc.) are excluded. CSS is preserved; imported source should contain body markup, with styles in `styles.css`. Images may use data or HTTPS URLs. Source export is a snapshot of the current HTML/CSS; revision history is kept in the browser rather than the source ZIP.

PDF / Print opens the browser print dialog for just the document; choose Save as PDF. Page rendering uses the source CSS, including print rules. Final pagination and available PDF destinations depend on the browser. There is no server PDF rendering service.

## Verification

```sh
npm run build
npm test
npm audit
```

Vitest unit/integration tests cover numbered read/edit/search tools, safety and concurrent revision conflicts, undo, multiple-document browser storage/deletion, visual edits, source ZIP round trips and sanitization, PDF print invocation, Markdown chat, token usage and New chat, streamed tool cycles, stop, upstream errors, server-side API credentials, math, Ollama web routing, datetime injection, and production cache headers. Build before testing because cache-header integration tests inspect the production output. Provider calls are mocked; no paid live inference is run by tests. UI integration tests run in jsdom; final visual rendering, selection behavior and PDF pagination should also be checked manually in a browser.

## Assistant attachments and document images

Use **Attach files** to queue up to five files (10 MB each), then Send. PDF, Word (.docx), PowerPoint (.pptx), Excel (.xlsx/.xls), CSV/TSV, text, Markdown, HTML, JSON/XML, EPUB, Outlook .msg, and common raster images are accepted. Files are converted to Markdown with Microsoft's [MarkItDown](https://github.com/microsoft/markitdown); [markitdown-ocr](https://github.com/microsoft/markitdown/tree/main/packages/markitdown-ocr) adds OCR for scanned PDFs and embedded Office images. Standalone images produce text and visual descriptions for the assistant to reason about. These descriptions are not direct access to the rendered editor.

Parsing uses the exact same `OLLAMA_MODEL` and server credential as chat, through [Ollama's OpenAI-compatible endpoint](https://docs.ollama.com/api/openai-compatibility). No alternate vision model is selected. Image reasoning requires that configured model to support vision; failed vision calls are surfaced instead of silently accepting incomplete OCR. Conversion is limited to three minutes and 200,000 extracted characters per file. Stop cancels the parser. Failed document uploads remain queued for retry; no partial document context is sent to chat. For insertable raster images, an OCR failure is explicitly included in the context and the original remains available for insertion; the assistant must not invent visual details. Extracted content stays in the chat until New chat, switching documents, or reload.

Files are uploaded to the app server only when Send is pressed. Temporary conversion files are removed when conversion exits normally, including errors; forced process termination can leave temporary files for the host to clean up. Extracted content and image data needed for OCR are sent to Ollama Cloud. The server does not keep an attachment library. `MARKITDOWN_PYTHON` can select a Python environment; otherwise the server prefers `.venv/bin/python`, then `python3`.

Attach a PNG, JPEG, WebP, or GIF in chat and ask the assistant to add it to your document. The assistant uses `insert_image` to place the original file (up to the 10 MB attachment limit), add alt text and an optional caption, and save the result. Images remain available across turns in the current chat. New chat, switching documents, or reload releases unused attachment originals; images already inserted remain embedded in the document.

Use **Insert images** in the document toolbar to select one or multiple PNG, JPEG, WebP, or GIF files (10 MB each). Selected images are inserted together in selection order at the selection, or at the end when no selection exists. If any selected file cannot be read or is unsupported, the batch is left unapplied. Images are embedded as data URLs, sized to fit the document width, and remain drafts until Save. They persist in browser storage, revisions, source ZIP export/import, and browser printing. Large images increase storage and source/context size. Source ZIP imports allow up to 32 MB of extracted HTML/CSS to accommodate embedded images.

Parser smoke tests use real conversion libraries and mock Ollama vision, without paid requests:

```sh
.venv/bin/python -m unittest discover -s tests -p test_parser.py
npx vitest run tests/attachments.test.ts tests/attachments-ui.test.tsx
```
