import type { AionChatTransport, ChatAgent } from "../../../src/index";
import { normalizeAionResponse } from "../../../src/a2a/normalize";
import { normalizeAionRemoteConversation } from "../../../src/conversations/directory";

const taskId = "shared-task";
const timestamp = "2026-09-01T12:00:00.000Z";
const message = (contextId: string, messageId: string, role: string, text: string) =>
  ({ contextId, taskId, messageId, role, parts: [{ text }] });
const artifact = (contextId: string, artifactId: string, text: string) =>
  ({ contextId, taskId, artifactId, parts: [{ text }] });
const report = {
  artifactId: "report",
  parts: [{ filename: "report.csv", url: "https://example.org/report.csv", mediaType: "text/csv" }],
};
const saved = new Map<string, { userId: string; question: string }>();

function history(contextId: string) {
  const base = [
    message(contextId, "first-user", "ROLE_USER", "Initial question"),
    message(contextId, "first-answer", "ROLE_AGENT", "First recorded answer"),
    message(contextId, "second-user", "ROLE_USER", "Pending question"),
  ];
  const turn = saved.get(contextId);
  if (turn) base.push(
    message(contextId, turn.userId, "ROLE_USER", turn.question),
    message(contextId, "final-agent", "ROLE_AGENT", "Final recorded answer"),
  );
  return base;
}

export function restoredThread(agent: ChatAgent, contextId: string, pageToken?: string) {
  if (pageToken === "older") {
    return normalizeAionRemoteConversation({ contextId, lastActivityAt: timestamp, nextPageToken: "",
      tasks: [{ id: "older-task", contextId, status: { state: "completed" },
        history: [{ messageId: "old-user", role: "ROLE_USER", parts: [{ text: "Archived question" }] },
          { messageId: "projected-reply", role: "ROLE_AGENT", parts: [{ text: "Recovered reply" }] }],
        artifacts: [{ artifactId: "aion:stream-delta", parts: [{ text: "Recovered reply" }] }, report],
      }],
    }, agent, contextId, () => crypto.randomUUID());
  }
  const completed = saved.has(contextId);
  return normalizeAionRemoteConversation({
    contextId, lastActivityAt: timestamp, nextPageToken: "older",
    tasks: [{ id: taskId, contextId, history: history(contextId),
    status: { state: completed ? "TASK_STATE_COMPLETED" : "TASK_STATE_WORKING",
      message: message(contextId, "progress", "ROLE_AGENT", "Task status text") },
    artifacts: [
      artifact(contextId, "aion:stream-delta", completed ? "Final stream" : "Partial stored stream"),
      ...(completed ? [artifact(contextId, "aion:assistant-answer", "Final live delivery"), report] : []),
    ] }],
  }, agent, contextId, () => crypto.randomUUID());
}

export const transcriptTransport: AionChatTransport = {
  async *stream(request) {
    const contextId = request.contextId!;
    const coordinates = {
      requestId: request.requestId, turnId: request.turnId,
      occurredAt: timestamp, createEventId: () => crypto.randomUUID(),
    };
    yield* normalizeAionResponse({ kind: "artifact-update", taskId, contextId,
      artifact: artifact(contextId, "aion:stream-delta", "Live partial"), lastChunk: false,
    }, coordinates);
    await new Promise<void>((resolve) => window.addEventListener("finish-transcript", () => resolve(), { once: true }));
    const question = request.message.parts.find((part) => part.type === "text")?.text ?? "";
    saved.set(contextId, { userId: request.message.id, question });
    yield* normalizeAionResponse({ kind: "task", id: taskId, contextId,
      history: history(contextId),
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [artifact(contextId, "aion:assistant-answer", "Final live delivery"), report],
    }, coordinates);
  },
};
