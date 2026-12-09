import { ndjson, type Message, type ToolCall } from "./protocol";
export type Event = { kind: string; content: string };
export async function runAgent(opts: {
  messages: Message[];
  model: string;
  signal: AbortSignal;
  headers: Record<string, string>;
  document: () => { title: string; revision: number };
  execute: (call: ToolCall) => Promise<unknown>;
  event: (e: Event) => void;
  onMessages?: (messages: Message[]) => void;
  fetcher?: typeof fetch;
}) {
  const fetcher = opts.fetcher || fetch;
  const messages = [...opts.messages];
  while (!opts.signal.aborted) {
    const doc = opts.document();
    opts.event({
      kind: "request",
      content: `${opts.model} · ${new Date().toISOString()} · revision ${doc.revision}`,
    });
    const response = await fetcher("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...opts.headers },
      signal: opts.signal,
      body: JSON.stringify({ model: opts.model, messages, ...doc }),
    });
    if (!response.ok)
      throw Error((await response.json()).error || `HTTP ${response.status}`);
    if (!response.body) throw Error("Empty stream");
    const assistant: Message = { role: "assistant", content: "" };
    const calls: ToolCall[] = [];
    let done = false;
    for await (const chunk of ndjson(response.body)) {
      if (chunk.error) throw Error(chunk.error);
      const m = chunk.message || {};
      if (m.content) {
        assistant.content += m.content;
        opts.event({ kind: "text", content: m.content });
      }
      if (m.thinking) {
        assistant.thinking = (assistant.thinking || "") + m.thinking;
        opts.event({ kind: "thinking", content: m.thinking });
      }
      if (m.tool_calls) calls.push(...m.tool_calls);
      if (chunk.done) {
        done = true;
        opts.event({
          kind: "usage",
          content: JSON.stringify({
            input: chunk.prompt_eval_count,
            output: chunk.eval_count,
          }),
        });
      }
    }
    if (!done) throw Error("Stream interrupted before completion");
    if (calls.length) assistant.tool_calls = calls;
    messages.push(assistant);
    opts.onMessages?.([...messages]);
    if (!calls.length) return messages;
    for (const call of calls) {
      opts.signal.throwIfAborted();
      opts.event({ kind: "tool", content: JSON.stringify(call) });
      let result;
      try {
        result = await opts.execute(call);
      } catch (e) {
        result = { error: (e as Error).message };
      }
      const content = JSON.stringify(result);
      opts.event({ kind: "result", content });
      messages.push({ role: "tool", tool_name: call.function.name, content });
      opts.onMessages?.([...messages]);
    }
  }
  return messages;
}
