import { describe, expect, it } from "vitest";

import type { ChatMessage, ChatTransportEvent } from "./index";
import {
  createChatConversationState,
  getChatText,
  reduceChatConversation,
} from "./index";

const STARTED_AT = "2026-08-31T12:00:00.000Z";
const UPDATED_AT = "2026-08-31T12:00:01.000Z";

function userMessage(): ChatMessage {
  return {
    id: "message-user-1",
    role: "user",
    parts: [{ type: "text", text: "Tell me the status." }],
    createdAt: STARTED_AT,
  };
}

function startedEvent(
  overrides: Partial<Extract<ChatTransportEvent, { type: "run.started" }>> = {},
): Extract<ChatTransportEvent, { type: "run.started" }> {
  return {
    type: "run.started",
    eventId: "event-start-1",
    requestId: "request-1",
    occurredAt: STARTED_AT,
    turnId: "turn-1",
    attempt: 1,
    userMessage: userMessage(),
    ...overrides,
  };
}

describe("reduceChatConversation", () => {
  it("reconstructs streamed artifacts without applying duplicate chunks", () => {
    const initial = reduceChatConversation(
      createChatConversationState("conversation-1"),
      startedEvent(),
    );
    const firstChunk: ChatTransportEvent = {
      type: "artifact.updated",
      eventId: "event-artifact-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
      turnId: "turn-1",
      append: false,
      artifact: {
        id: "task-1:aion:stream-delta",
        artifactId: "aion:stream-delta",
        taskId: "task-1",
        contextId: "context-1",
        name: "Stream delta",
        parts: [{ type: "text", text: "Daily " }],
        lastChunk: false,
      },
    };
    const secondChunk: ChatTransportEvent = {
      ...firstChunk,
      eventId: "event-artifact-2",
      append: true,
      artifact: {
        ...firstChunk.artifact,
        parts: [{ type: "text", text: "status" }],
        lastChunk: true,
      },
    };

    const afterFirst = reduceChatConversation(initial, firstChunk);
    const afterDuplicate = reduceChatConversation(afterFirst, firstChunk);
    const result = reduceChatConversation(afterDuplicate, secondChunk);

    expect(afterDuplicate).toBe(afterFirst);
    expect(
      getChatText(result.artifacts["task-1:aion:stream-delta"]!.parts),
    ).toBe(
      "Daily status",
    );
    expect(result.artifacts["task-1:aion:stream-delta"]?.parts).toHaveLength(1);
    expect(result.turns[0]?.artifactIds).toEqual([
      "task-1:aion:stream-delta",
    ]);
    expect(result.contextId).toBe("context-1");
  });

  it("preserves input-required task status and its assistant message", () => {
    const initial = reduceChatConversation(
      createChatConversationState("conversation-1"),
      startedEvent(),
    );
    const assistantMessage: ChatMessage = {
      id: "message-assistant-1",
      role: "assistant",
      parts: [{ type: "text", text: "Which project?" }],
      contextId: "context-1",
      taskId: "task-1",
      createdAt: UPDATED_AT,
    };
    const result = reduceChatConversation(initial, {
      type: "task.status-changed",
      eventId: "event-status-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
      turnId: "turn-1",
      taskId: "task-1",
      contextId: "context-1",
      state: "input-required",
      final: true,
      message: assistantMessage,
    });

    expect(result.activeRun?.status).toBe("running");
    const settled = reduceChatConversation(result, {
      type: "run.completed", eventId: "event-complete-1",
      requestId: "request-1", occurredAt: UPDATED_AT,
    });
    expect(settled.activeRun?.status).toBe("input-required");
    expect(result.turns[0]).toMatchObject({
      status: "input-required",
      taskIds: ["task-1"],
      assistantMessageIds: ["message-assistant-1"],
    });
    expect(result.tasks["task-1"]?.status).toMatchObject({
      state: "input-required",
      message: assistantMessage,
    });
    expect(result.transcript.slice(-2)).toEqual([
      { type: "message", id: "message-assistant-1", turnId: "turn-1" },
      { type: "task", id: "task-1" },
    ]);
  });

  it("derives the assistant transcript from a unary task snapshot", () => {
    const initial = reduceChatConversation(
      createChatConversationState("conversation-1"),
      startedEvent(),
    );
    const historyMessage: ChatMessage = {
      id: "message-history-1",
      role: "assistant",
      parts: [{ type: "text", text: "Earlier context" }],
      contextId: "context-1",
      taskId: "task-1",
      createdAt: UPDATED_AT,
    };
    const statusMessage: ChatMessage = {
      ...historyMessage,
      id: "message-status-1",
      parts: [{ type: "text", text: "Final answer" }],
    };
    const result = reduceChatConversation(initial, {
      type: "task.received",
      eventId: "event-task-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
      turnId: "turn-1",
      task: {
        id: "task-1",
        contextId: "context-1",
        status: {
          state: "completed",
          message: statusMessage,
          timestamp: UPDATED_AT,
        },
        history: [historyMessage],
        artifactIds: [],
      },
    });

    expect(result.turns[0]).toMatchObject({
      status: "completed",
      assistantMessageIds: ["message-history-1", "message-status-1"],
    });
    expect(result.messages.map((message) => message.id)).toEqual([
      "message-user-1",
      "message-history-1",
      "message-status-1",
    ]);
  });

  it.each(["completed", "input-required", "auth-required"] as const)(
    "accepts final content without reopening a %s task", (outcome) => {
      const initial = reduceChatConversation(
        createChatConversationState("conversation-1"), startedEvent(),
      );
      const completed: ChatTransportEvent = {
        type: "task.status-changed", eventId: "task-completed",
        requestId: "request-1", occurredAt: UPDATED_AT, turnId: "turn-1",
        taskId: "task-1", contextId: "context-1", state: outcome, final: true,
      };
      const draining = reduceChatConversation(initial, completed);
      expect(draining.activeRun?.status).toBe("running");
      expect(draining.activeRun?.completedAt).toBeUndefined();
      const stale: ChatTransportEvent = {
        ...completed, eventId: "stale-working", state: "working", final: false,
      };
      expect(reduceChatConversation(draining, stale)).toBe(draining);
      const finalSnapshot: ChatTransportEvent = {
        type: "task.received", eventId: "final-snapshot",
        requestId: "request-1", occurredAt: UPDATED_AT, turnId: "turn-1",
        task: { id: "task-1", contextId: "context-1", status: { state: outcome },
          history: [{ id: "answer", role: "assistant", createdAt: UPDATED_AT,
            parts: [{ type: "text", text: "Final answer" }] }], artifactIds: [] },
      };
      const final = reduceChatConversation(draining, finalSnapshot);
      expect(final.messages.at(-1)?.id).toBe("answer");
      expect(reduceChatConversation(final, finalSnapshot)).toBe(final);
      const settled = reduceChatConversation(final, {
        type: "run.completed", eventId: "stream-ended",
        requestId: "request-1", occurredAt: UPDATED_AT,
      });
      expect(settled.activeRun?.status).toBe(outcome);
      expect(reduceChatConversation(settled, {
        ...finalSnapshot, eventId: "after-closure",
      })).toBe(settled);
      expect(reduceChatConversation(settled, stale)).toBe(settled);
    },
  );

  it("settles completed, failed, and canceled runs distinctly", () => {
    const cases = [
      {
        event: {
          type: "run.completed",
          eventId: "event-terminal",
          requestId: "request-1",
          occurredAt: UPDATED_AT,
        } satisfies ChatTransportEvent,
        status: "completed",
      },
      {
        event: {
          type: "run.failed",
          eventId: "event-terminal",
          requestId: "request-1",
          occurredAt: UPDATED_AT,
          error: {
            code: "transport_unavailable",
            message: "The agent could not be reached.",
            retryable: true,
          },
        } satisfies ChatTransportEvent,
        status: "failed",
      },
      {
        event: {
          type: "run.canceled",
          eventId: "event-terminal",
          requestId: "request-1",
          occurredAt: UPDATED_AT,
        } satisfies ChatTransportEvent,
        status: "canceled",
      },
    ] as const;

    for (const testCase of cases) {
      const running = reduceChatConversation(
        createChatConversationState("conversation-1"),
        startedEvent(),
      );
      const result = reduceChatConversation(running, testCase.event);

      expect(result.activeRun?.status).toBe(testCase.status);
      expect(result.activeRun?.completedAt).toBe(UPDATED_AT);
      expect(result.turns[0]?.status).toBe(testCase.status);
    }
  });

  it("starts a retry without duplicating its turn or user message", () => {
    const running = reduceChatConversation(
      createChatConversationState("conversation-1"),
      startedEvent(),
    );
    const failed = reduceChatConversation(running, {
      type: "run.failed",
      eventId: "event-failed-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
      error: {
        code: "network_error",
        message: "Connection lost.",
        retryable: true,
      },
    });
    const retry = reduceChatConversation(
      failed,
      startedEvent({
        eventId: "event-start-2",
        requestId: "request-2",
        occurredAt: "2026-08-31T12:00:02.000Z",
        attempt: 2,
      }),
    );
    const staleResult = reduceChatConversation(retry, {
      type: "message.delta",
      eventId: "event-late-1",
      requestId: "request-1",
      occurredAt: "2026-08-31T12:00:03.000Z",
      turnId: "turn-1",
      messageId: "message-late",
      text: "stale",
    });

    expect(retry.turns).toHaveLength(1);
    expect(retry.messages).toHaveLength(1);
    expect(retry.turns[0]?.requestIds).toEqual(["request-1", "request-2"]);
    expect(retry.activeRun).toMatchObject({
      requestId: "request-2",
      attempt: 2,
      status: "running",
    });
    expect(staleResult).toBe(retry);
  });

  it("reconciles a streamed message with a complete message snapshot", () => {
    const running = reduceChatConversation(
      createChatConversationState("conversation-1"),
      startedEvent(),
    );
    const partial = reduceChatConversation(running, {
      type: "message.delta",
      eventId: "event-delta-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
      turnId: "turn-1",
      messageId: "message-assistant-1",
      text: "Hel",
    });
    const result = reduceChatConversation(partial, {
      type: "message.received",
      eventId: "event-message-1",
      requestId: "request-1",
      occurredAt: "2026-08-31T12:00:02.000Z",
      turnId: "turn-1",
      message: {
        id: "message-assistant-1",
        role: "assistant",
        parts: [{ type: "text", text: "Hello" }],
        contextId: "context-1",
        createdAt: "2026-08-31T12:00:02.000Z",
      },
    });

    const assistant = result.messages.find(
      (message) => message.id === "message-assistant-1",
    );
    expect(assistant && getChatText(assistant.parts)).toBe("Hello");
    expect(result.turns[0]?.assistantMessageIds).toEqual([
      "message-assistant-1",
    ]);
  });

  it("renders live status and attachment updates for a task already listed in restored details", () => {
    const id = "task:report";
    const artifact = { id, artifactId: "report", taskId: "task", contextId: "context",
      parts: [{ type: "text" as const, text: "Original" }], lastChunk: true };
    const task = { id: "task", contextId: "context", status: { state: "working" as const },
      history: [], artifactIds: [id] };
    let state = reduceChatConversation({ ...createChatConversationState("context"),
      tasks: { task }, artifacts: { [id]: artifact },
      transcript: [{ type: "artifact", id, source: "context" }, { type: "task", id: "task", source: "context" }],
    }, startedEvent());
    const base = { requestId: "request-1", turnId: "turn-1", occurredAt: UPDATED_AT };
    state = reduceChatConversation(state, { ...base, type: "artifact.updated", eventId: "revision",
      append: false, artifact: { ...artifact, parts: [{ type: "text", text: "Updated" }] } });
    state = reduceChatConversation(state, { ...base, type: "task.status-changed", eventId: "pause",
      taskId: "task", contextId: "context", state: "input-required", final: true });
    expect(state.transcript.filter((item) => item.source === "context")).toHaveLength(2);
    expect(state.transcript.filter((item) => item.source === undefined).map((item) => item.type))
      .toEqual(["message", "artifact", "task"]);
    expect(state.tasks.task?.status.state).toBe("input-required");
  });

  it("continues an appended stream from the restored request and preserves its earlier message", () => {
    const user = userMessage();
    const earlier: ChatMessage = { ...user, id: "previous", role: "assistant",
      parts: [{ type: "text", text: "Recorded" }] };
    const id = "task:aion:stream-delta";
    const artifact = { id, taskId: "task", contextId: "context", artifactId: "aion:stream-delta",
      parts: [{ type: "text" as const, text: "Partial" }], lastChunk: false };
    let state = reduceChatConversation({ ...createChatConversationState("context"),
      messages: [earlier, user], artifacts: { [id]: artifact },
      transcript: [{ type: "message", id: earlier.id, source: "context" },
        { type: "message", id: user.id, source: "context" }, { type: "artifact", id, source: "context" }],
    }, startedEvent());
    const base = { requestId: "request-1", turnId: "turn-1", occurredAt: UPDATED_AT };
    state = reduceChatConversation(state, { ...base, type: "message.received", eventId: "replay",
      message: { ...earlier, parts: [{ type: "text", text: "Stale update" }] } });
    state = reduceChatConversation(state, { ...base, type: "artifact.updated", eventId: "suffix",
      append: true, artifact: { ...artifact, parts: [{ type: "text", text: " reply" }] } });
    expect(state.messages[0]).toEqual(earlier);
    const liveArtifact = state.turns[0]!.artifactIds[0]!;
    expect(getChatText(state.artifacts[liveArtifact]!.parts)).toBe("Partial reply");
    expect(getChatText(state.artifacts[id]!.parts)).toBe("Partial");
  });

  it.each(["task-1", "task-2"])("retains both turns when the next response uses %s", (secondTaskId) => {
    let state = reduceChatConversation(
      createChatConversationState("conversation-1"),
      startedEvent(),
    );
    state = reduceChatConversation(state, {
      type: "artifact.updated",
      eventId: "event-artifact-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
      turnId: "turn-1",
      append: false,
      artifact: {
        id: "task-1:aion:stream-delta",
        artifactId: "aion:stream-delta",
        taskId: "task-1",
        contextId: "context-1",
        parts: [{ type: "text", text: "First answer" }],
        lastChunk: true,
      },
    });
    state = reduceChatConversation(state, {
      type: "run.completed",
      eventId: "event-complete-1",
      requestId: "request-1",
      occurredAt: UPDATED_AT,
    });
    state = reduceChatConversation(
      state,
      startedEvent({
        eventId: "event-start-2",
        requestId: "request-2",
        turnId: "turn-2",
        userMessage: {
          ...userMessage(),
          id: "message-user-2",
          parts: [{ type: "text", text: "Second question" }],
        },
      }),
    );
    state = reduceChatConversation(state, {
      type: "artifact.updated",
      eventId: "event-artifact-2",
      requestId: "request-2",
      occurredAt: UPDATED_AT,
      turnId: "turn-2",
      append: false,
      artifact: {
        id: `${secondTaskId}:aion:stream-delta`,
        artifactId: "aion:stream-delta",
        taskId: secondTaskId,
        contextId: "context-1",
        parts: [{ type: "text", text: "Second answer" }],
        lastChunk: true,
      },
    });

    const secondArtifact = state.turns[1]!.artifactIds[0]!;
    expect(getChatText(state.artifacts[secondArtifact]!.parts)).toBe("Second answer");
    expect(getChatText(state.artifacts["task-1:aion:stream-delta"]!.parts)).toBe("First answer");
    expect(state.transcript).toEqual([
      { type: "message", id: "message-user-1", turnId: "turn-1" },
      { type: "artifact", id: "task-1:aion:stream-delta", turnId: "turn-1" },
      { type: "message", id: "message-user-2", turnId: "turn-2" },
      { type: "artifact", id: secondArtifact, turnId: "turn-2" },
    ]);
  });
});
