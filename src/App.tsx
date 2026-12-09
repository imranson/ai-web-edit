import React, { useEffect, useRef, useState } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import {
  change,
  createDoc,
  editDoc,
  findDoc,
  loadDocs,
  readDoc,
  STORAGE_KEY,
  undo,
  type Doc,
  type Source,
} from "./documents";
import {
  clean,
  download,
  exportSource,
  frameSource,
  importSource,
} from "./files";
import { runAgent, type Event } from "./agent";
import type { Message, ToolCall } from "./protocol";
export default function App() {
  const [docs, setDocs] = useState<Doc[]>(() => {
    const d = loadDocs(localStorage);
    return d.length ? d : [createDoc()];
  });
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const [id, setId] = useState(docs[0]?.id);
  const active = docs.find((d) => d.id === id);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [error, setError] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(true);
  const [model, setModel] = useState("");
  const [capacity, setCapacity] = useState<number | null>(null);
  const [capacityError, setCapacityError] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [usage, setUsage] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [clock, setClock] = useState(new Date());
  useEffect(() => {
    const abort = new AbortController();
    fetch("/api/config", { signal: abort.signal })
      .then(async (response) => {
        const config = await response.json();
        if (!response.ok)
          throw Error(config.error || "Unable to load configuration");
        if (abort.signal.aborted) return;
        setModel(config.model);
        setCapacity(config.contextCapacity);
        setCapacityError(config.contextError || "");
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError((e as Error).message);
      });
    return () => abort.abort();
  }, []);
  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(docs));
    } catch {
      setError(
        "Browser storage is full or unavailable. Export your documents before closing.",
      );
    }
  }, [docs]);
  function update(next: Doc) {
    const list = docsRef.current.map((d) => (d.id === next.id ? next : d));
    docsRef.current = list;
    activeRef.current = next;
    setDocs(list);
  }
  function syncFrame() {
    setFrameVersion((v) => v + 1);
  }
  useEffect(() => {
    if (!active || !frame.current) return;
    const el = frame.current;
    const onLoad = () => {
      const body = el.contentDocument?.body;
      if (!body) return;
      body.addEventListener("input", () => {
        const current = activeRef.current;
        if (current?.id !== active.id) return;
        update(
          change(current, { html: clean(body.innerHTML), css: current.css }),
        );
      });
    };
    el.addEventListener("load", onLoad);
    el.srcdoc = frameSource(active);
    return () => el.removeEventListener("load", onLoad);
  }, [id, frameVersion]);
  function resetChat() {
    setMessages([]);
    setEvents([]);
    setDraft("");
    setUsage(null);
  }
  function select(next: string) {
    setId(next);
    resetChat();
  }
  function add() {
    const doc = createDoc();
    const list = [...docsRef.current, doc];
    docsRef.current = list;
    setDocs(list);
    select(doc.id);
  }
  function remove(all = false) {
    if (
      !confirm(
        all
          ? "Clear all documents and chat data from this browser?"
          : "Delete this document?",
      )
    )
      return;
    const list = all ? [] : docsRef.current.filter((d) => d.id !== id);
    docsRef.current = list;
    setDocs(list);
    setId(list[0]?.id);
    resetChat();
    if (all) {
      localStorage.removeItem(STORAGE_KEY);
    }
  }
  const headers = {};
  async function execute(call: ToolCall, docId: string) {
    const { name, arguments: a } = call.function;
    const doc = docsRef.current.find((d) => d.id === docId);
    if (!doc) throw Error("Document removed");
    if (
      ["read_doc", "find_doc", "edit_doc"].includes(name) &&
      !["html", "css"].includes(a.source)
    )
      throw Error("source must be html or css");
    const source = a.source as Source;
    switch (name) {
      case "datetime":
        return {
          utc: new Date().toISOString(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
      case "read_doc":
        return readDoc(doc, source, a.start, a.end);
      case "find_doc":
        return findDoc(
          doc,
          source,
          a.pattern,
          a.flags,
          a.start,
          a.end,
          a.context,
          a.limit,
        );
      case "edit_doc": {
        const next = editDoc(doc, source, a.revision, a.oldLines, a.newLines);
        if (clean(next.html) !== next.html)
          throw Error(
            "HTML contains unsupported active content; use document markup only",
          );
        update(next);
        syncFrame();
        return { revision: next.revision, changed: true };
      }
      case "math":
      case "web_search":
      case "web_fetch": {
        const r = await fetch("/api/tool", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          signal: controller.current?.signal,
          body: JSON.stringify({ name, args: a }),
        });
        const value = await r.json();
        if (!r.ok) throw Error(value.error);
        return value;
      }
      default:
        throw Error("Unknown tool");
    }
  }
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim() || !active || busy || !model) return;
    const initial = [...messages, { role: "user" as const, content: prompt }];
    setMessages(initial);
    setPrompt("");
    setDraft("");
    setBusy(true);
    setError("");
    const abort = new AbortController();
    controller.current = abort;
    const docId = active.id;
    try {
      const result = await runAgent({
        messages: initial,
        model,
        signal: abort.signal,
        headers,
        document: () => {
          const d = docsRef.current.find((d) => d.id === docId)!;
          return { title: d.title, revision: d.revision };
        },
        execute: (c) => execute(c, docId),
        onMessages: (ms) => {
          setMessages(ms);
          setDraft("");
        },
        event: (event) => {
          setEvents((es) => [...es, event]);
          if (event.kind === "text") setDraft((s) => s + event.content);
          if (event.kind === "usage") {
            const u = JSON.parse(event.content);
            if (typeof u.input === "number")
              setUsage(u.input + (u.output || 0));
          }
        },
      });
      setMessages(result);
      setDraft("");
    } catch (e) {
      setError(
        abort.signal.aborted
          ? "Stopped. Completed edits are retained and can be undone."
          : (e as Error).message,
      );
    } finally {
      setBusy(false);
    }
  }
  function print() {
    const win = frame.current?.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
  }
  return (
    <div className="app">
      <header>
        <strong>Writer</strong>
        <span className="muted">HTML + CSS · saved in this browser</span>
        <span className="spacer" />
        <time>{clock.toLocaleString()}</time>
        <button
          aria-expanded={sidebarOpen}
          aria-controls="document-library"
          onClick={() => setSidebarOpen((open) => !open)}
        >
          {sidebarOpen ? "Hide sidebar" : "Show sidebar"}
        </button>
        <button
          aria-expanded={chatOpen}
          aria-controls="assistant-chat"
          onClick={() => setChatOpen((open) => !open)}
        >
          {chatOpen ? "Hide chat" : "Show chat"}
        </button>
      </header>
      <main>
        <aside id="document-library" className="library" hidden={!sidebarOpen}>
          <button disabled={busy} onClick={add}>
            + New document
          </button>
          <nav>
            {docs.map((d) => (
              <button
                disabled={busy}
                className={d.id === id ? "selected" : ""}
                key={d.id}
                onClick={() => select(d.id)}
              >
                {d.title}
              </button>
            ))}
          </nav>
          <span className="spacer" />
          <button disabled={busy || !active} onClick={() => remove()}>
            Delete document
          </button>
          <button disabled={busy || !docs.length} onClick={() => remove(true)}>
            Clear all files
          </button>
        </aside>
        <section className="workspace">
          <div className="toolbar">
            {active && (
              <input
                aria-label="Document title"
                value={active.title}
                onChange={(e) => update({ ...active, title: e.target.value })}
              />
            )}
            <span className="spacer" />
            <button
              disabled={!active?.history.length}
              onClick={() => {
                if (active) {
                  update(undo(active));
                  syncFrame();
                }
              }}
            >
              Undo
            </button>
            <button disabled={!active} onClick={print}>
              PDF / Print
            </button>
            <button
              disabled={!active}
              onClick={() =>
                active &&
                exportSource(active)
                  .then((b) => download(b, `${active.title}.zip`))
                  .catch((e) => setError(e.message))
              }
            >
              Export source
            </button>
            <button
              disabled={busy}
              onClick={() => importInput.current?.click()}
            >
              Import source
            </button>
            <input
              hidden
              type="file"
              accept=".zip"
              ref={importInput}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try {
                  const source = await importSource(file);
                  const doc = {
                    ...createDoc(),
                    ...source,
                    title: file.name.replace(/\.zip$/i, ""),
                  };
                  setDocs([...docsRef.current, doc]);
                  select(doc.id);
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            />
          </div>
          {active ? (
            <>
              <div className="formatbar">
                {[
                  "bold",
                  "italic",
                  "insertUnorderedList",
                  "insertOrderedList",
                ].map((cmd) => (
                  <button
                    key={cmd}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      const doc = frame.current?.contentDocument;
                      doc?.execCommand(cmd);
                      if (doc?.body) {
                        update(
                          change(activeRef.current!, {
                            html: clean(doc.body.innerHTML),
                            css: activeRef.current!.css,
                          }),
                        );
                      }
                    }}
                  >
                    {
                      (
                        {
                          bold: "Bold",
                          italic: "Italic",
                          insertUnorderedList: "Bullets",
                          insertOrderedList: "Numbered list",
                        } as any
                      )[cmd]
                    }
                  </button>
                ))}
                <span className="spacer" />
                <small>
                  Revision {active.revision} ·{" "}
                  {
                    active.html
                      .replace(/<[^>]*>/g, " ")
                      .trim()
                      .split(/\s+/).length
                  }{" "}
                  words
                </small>
              </div>
              <iframe
                ref={frame}
                title="Editable document"
                sandbox="allow-same-origin allow-modals"
              />
            </>
          ) : (
            <div className="empty">
              <h2>Your writing workspace</h2>
              <p>Create a document or import an HTML/CSS source ZIP.</p>
              <button onClick={add}>New document</button>
            </div>
          )}
        </section>
        <section id="assistant-chat" className="chat" hidden={!chatOpen}>
          <div className="toolbar">
            <strong>Assistant</strong>
            <span className="spacer" />
            <button disabled={busy} onClick={resetChat}>
              New chat
            </button>
          </div>
          <div className="context">
            <span>
              {usage === null
                ? "Context: awaiting model usage"
                : capacity === null
                  ? `Context: ${usage.toLocaleString()} tokens · capacity unavailable`
                  : `Context: ${usage.toLocaleString()} / ${capacity.toLocaleString()} tokens (${Math.round((usage / capacity) * 100)}%)`}
            </span>
            {capacity !== null && (
              <progress
                aria-label="Context usage"
                value={usage || 0}
                max={capacity}
              />
            )}
            <small>
              {capacityError
                ? `Capacity unavailable: ${capacityError}`
                : capacity !== null
                  ? `Model capacity: ${capacity.toLocaleString()} tokens · from Ollama`
                  : "Loading model capacity…"}
            </small>
          </div>
          <div className="transcript" aria-live="polite">
            {!messages.length && (
              <p className="muted">
                Ask for a draft, a revision, research, or help with any writing
                task. You can keep editing while the assistant works. Requested
                content is sent to Ollama Cloud; chat stays in memory.
              </p>
            )}
            {messages
              .filter((m) => m.role !== "tool")
              .map((m, i) => (
                <article key={i}>
                  <b>{m.role === "user" ? "You" : "Assistant"}</b>
                  <div
                    dangerouslySetInnerHTML={{
                      __html: DOMPurify.sanitize(
                        marked.parse(m.content, { async: false }),
                      ),
                    }}
                  />
                </article>
              ))}
            {draft && (
              <article>
                <b>Assistant {busy && "· streaming"}</b>
                <div
                  dangerouslySetInnerHTML={{
                    __html: DOMPurify.sanitize(
                      marked.parse(draft, { async: false }),
                    ),
                  }}
                />
              </article>
            )}
            {events.length > 0 && (
              <details>
                <summary>Activity · {events.length} events</summary>
                {events.map((ev, i) => (
                  <div className="event" key={i}>
                    <b>{ev.kind}</b>
                    <pre>{ev.content}</pre>
                  </div>
                ))}
              </details>
            )}
          </div>
          <form onSubmit={send}>
            <textarea
              aria-label="Message"
              placeholder="Ask the assistant…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="toolbar">
              <small>{model || "Loading model…"}</small>
              <span className="spacer" />
              {busy ? (
                <button
                  type="button"
                  onClick={() => controller.current?.abort()}
                >
                  Stop
                </button>
              ) : (
                <button
                  disabled={!active || !prompt.trim() || !model}
                  type="submit"
                >
                  Send
                </button>
              )}
            </div>
          </form>
        </section>
      </main>
      {error && (
        <div role="alert" className="error">
          {error}
          <button onClick={() => setError("")}>Dismiss</button>
        </div>
      )}
    </div>
  );
}
