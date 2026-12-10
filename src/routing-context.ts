import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import type { RoutingContext } from "./engines.ts";

type ModelRef = { provider: string; id: string };
const simpleTask = /^(?:(?:please|first)\s+)*(?:read|list|show|locate|find|summarize|identify)\b/i;
const complexTask = /\b(?:refactor|migration|migrate|race condition|concurrency|deadlock|regression|cross-module|multiple files|root cause|architecture)\b/i;
const testCommand = /^(?:pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|npm\s+(?:test|run\s+test)\b|(?:pnpm|yarn|bun|cargo|go)\s+test\b|node\s+--test\b|make\s+test\b)/;

export function buildRoutingContext(
  request: Pick<ModelRouteRequest, "messages" | "previous" | "failed" | "reason">,
  economy: ModelRef,
  frontier: ModelRef,
): RoutingContext {
  const lastUser = request.messages.findLastIndex((message) => message.role === "user");
  const user = request.messages[lastUser];
  const content = user?.role === "user" ? user.content : [];
  const task = (typeof content === "string" ? content : content
    .map((part) => part.type === "text" ? part.text : "").join(" ")).trim();
  const complexity = complexTask.test(task) ? "complex" : simpleTask.test(task) ? "simple" : "unknown";

  const calls = new Map<string, { key: string; test: boolean }>();
  const failures = new Map<string, { count: number; test: boolean }>();
  const recoveredTests = new Set<string>();
  let results = 0;
  for (const message of request.messages.slice(lastUser + 1)) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const command = part.arguments.command;
        const bash = part.name === "bash" && typeof command === "string" ? command.trim() : null;
        calls.set(part.id, {
          key: JSON.stringify([part.name, part.arguments]),
          // Treat compound shell commands as ambiguous, even if they mention a test runner.
          test: bash !== null && !/[;&|<>\x60$\r\n]/.test(bash) && testCommand.test(bash),
        });
      }
    } else if (message.role === "toolResult") {
      results += 1;
      const call = calls.get(message.toolCallId);
      const key = call?.key ?? JSON.stringify(["unmatched", message.toolCallId]);
      if (message.isError) {
        failures.set(key, { count: (failures.get(key)?.count ?? 0) + 1, test: call?.test ?? false });
        recoveredTests.delete(key);
      } else if (failures.delete(key) && call?.test) {
        recoveredTests.add(key);
      }
    }
  }
  const open = [...failures.values()];
  const previous = request.failed?.model ?? request.previous?.model;
  const tier = previous?.provider === economy.provider && previous?.id === economy.id ? "economy"
    : previous?.provider === frontier.provider && previous?.id === frontier.id ? "frontier" : null;
  return {
    reason: request.reason,
    complexity,
    previousModel: previous ? { provider: previous.provider, id: previous.id, tier } : null,
    tools: {
      results,
      openFailures: open.length,
      failedTestCommands: open.filter((failure) => failure.test).length,
      repeatedFailures: open.filter((failure) => failure.count > 1).length,
      recoveredTestCommands: recoveredTests.size,
    },
  };
}
