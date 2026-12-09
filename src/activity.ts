import type { Event } from "./agent";
import type { ToolCall } from "./protocol";

export type ChatEntry =
  | { kind: "user" | "assistant"; content: string }
  | {
      kind: "activity";
      content: string;
      call?: ToolCall;
      result?: string;
    };

function toolSummary(call: ToolCall) {
  const { name, arguments: args } = call.function;
  const source = String(args.source || "document").toUpperCase();
  switch (name) {
    case "read_doc":
      return `Read ${source}${args.start != null ? ` lines ${args.start}–${args.end}` : ""}`;
    case "find_doc":
      return `Search ${source} for “${args.pattern}”`;
    case "edit_doc":
      return `Edit ${source}`;
    case "web_search":
      return `Search the web for “${args.query}”`;
    case "web_fetch":
      return `Read web page ${args.url}`;
    case "math":
      return `Calculate ${args.expression}`;
    case "datetime":
      return "Check the current time";
    default:
      return `Run ${name}`;
  }
}

// Keep one chronological display independent of the model's message history.
// Transport fragments and usage counters are not individual user activities.
export function appendActivity(
  entries: ChatEntry[],
  event: Event,
): ChatEntry[] {
  const last = entries.at(-1);
  switch (event.kind) {
    case "request":
      return [
        ...entries,
        { kind: "activity", content: "Working on your request…" },
      ];
    case "text":
      if (last?.kind === "assistant")
        return [
          ...entries.slice(0, -1),
          { ...last, content: last.content + event.content },
        ];
      return [...entries, { kind: "assistant", content: event.content }];
    case "tool": {
      const call = JSON.parse(event.content) as ToolCall;
      return [
        ...entries,
        { kind: "activity", content: toolSummary(call), call },
      ];
    }
    case "result":
      if (last?.kind !== "activity" || !last.call) return entries;
      return [...entries.slice(0, -1), { ...last, result: event.content }];
    case "error":
      return [
        ...entries.map((entry) =>
          entry.kind === "activity" && entry.call && entry.result === undefined
            ? { ...entry, result: JSON.stringify({ error: event.content }) }
            : entry,
        ),
        { kind: "activity", content: event.content },
      ];
    default:
      return entries;
  }
}

export function activityStatus(
  entry: Extract<ChatEntry, { kind: "activity" }>,
  busy: boolean,
) {
  if (!entry.call) return "";
  if (entry.result === undefined) return busy ? " · running" : " · interrupted";
  const result = JSON.parse(entry.result);
  return result?.error ? ` · failed: ${String(result.error)}` : " · complete";
}
