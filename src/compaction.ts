/**
 * Compaction for routed sessions. Pi decides when to compact and which messages to drop; this module writes the summary
 * from those messages without a model call, so it costs nothing and sends nothing to a provider.
 * The dropped messages also stay in memory: the policy must keep seeing the failures and edits they contain.
 */
import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";

type Message = ModelRouteRequest["messages"][number];
export const compactionSource = "routed-harness-local-summary";

const clip = (text: string, limit: number) => text.length <= limit ? text : `${text.slice(0, limit)}… [${text.length - limit} characters omitted]`;
const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part) => part?.type === "text" ? String(part.text) : "").join(" ").trim() : "";

export class CompactedHistory {
  private dropped: Message[] = [];
  private summary: string | null = null;

  get active(): boolean {
    return this.summary !== null;
  }

  clear(): void {
    this.dropped = [];
    this.summary = null;
  }

  static usable(messages: readonly unknown[]): Message[] {
    return messages.filter((message): message is Message => ["user", "assistant", "toolResult"].includes((message as Message)?.role));
  }

  commit(messages: readonly unknown[], summary: string): void {
    this.dropped.push(...CompactedHistory.usable(messages));
    this.summary = summary;
  }

  /** The conversation as it was before any compaction: dropped messages, then the live ones without Pi's summary message. */
  restore(messages: readonly Message[]): Message[] {
    const summary = this.summary;
    if (summary === null) return [...messages];
    return [...this.dropped, ...messages.filter((message) => message.role !== "user" || !textOf(message.content).includes(summary))];
  }

  summarize(messages: readonly unknown[], state: string[], previousSummary?: string): string {
    const all = [...this.dropped, ...CompactedHistory.usable(messages)];
    const requests = all.filter((message) => message.role === "user").map((message) => textOf(message.content));
    const results = new Map(all.flatMap((message) => message.role === "toolResult" ? [[message.toolCallId, message] as const] : []));
    const notes: string[] = [];
    const steps: string[] = [];
    for (const message of all) {
      if (message.role !== "assistant") continue;
      const note = textOf(message.content);
      if (note) notes.push(`- ${clip(note, 600)}`);
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const result = results.get(part.id);
        const outcome = !result ? "no result recorded" : result.isError ? `FAILED: ${clip(textOf(result.content), 600)}` : "ok";
        steps.push(`- ${part.name} ${clip(JSON.stringify(part.arguments), 300)}: ${outcome}`);
      }
    }
    const recent = (lines: string[], limit: number) => [
      ...(lines.length > limit ? [`- (${lines.length - limit} earlier entries omitted)`] : []), ...lines.slice(-limit)];
    return [
      "Earlier messages were replaced by this record. It was extracted from them without a model. File contents are not repeated: read a file again before relying on it.",
      // Only a resumed session has a summary whose messages are no longer in memory.
      ...(previousSummary && !this.dropped.length ? ["## Earlier summary", clip(previousSummary, 8000)] : []),
      "## User requests", ...(requests.length ? recent(requests.map((text) => `- ${clip(text, 8000)}`), 5) : ["- See the messages below."]),
      "## Tool calls so far", ...(steps.length ? recent(steps, 60) : ["- None."]),
      ...(notes.length ? ["## Assistant notes", ...recent(notes, 6)] : []),
      "## State", ...state.map((line) => `- ${line}`),
    ].join("\n");
  }
}
