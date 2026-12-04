import type { ChatTransportEvent } from "./events";
import type {
  ArtifactRecordId,
  ChatArtifact,
  ChatConversationState,
  ChatMessage,
  ChatTaskState,
  ChatTranscriptItem,
  ChatTurn,
  ChatTurnStatus,
  MessageId,
  TaskId,
  TurnId,
} from "./model";

const TERMINAL_RUN_STATUSES = new Set<ChatTurnStatus>([
  "completed",
  "failed",
  "canceled",
]);

function appendUnique<T>(values: readonly T[], value: T): readonly T[] {
  return values.includes(value) ? values : [...values, value];
}

function appendTranscriptItem(
  items: readonly ChatTranscriptItem[],
  item: ChatTranscriptItem,
): readonly ChatTranscriptItem[] {
  return items.some(
    (candidate) => candidate.type === item.type && candidate.id === item.id &&
      (item.type === "message" || candidate.source === item.source),
  )
    ? items
    : [...items, item];
}

function earlierMessage(item: ChatTranscriptItem, turnId: TurnId): boolean {
  return item.type === "message" && (item.source === "context" ||
    (item.turnId !== undefined && item.turnId !== turnId));
}

function appendMessageItems(
  items: readonly ChatTranscriptItem[],
  messages: readonly ChatMessage[],
  turnId: TurnId,
): readonly ChatTranscriptItem[] {
  return messages.reduce<readonly ChatTranscriptItem[]>(
    (current, message) =>
      appendTranscriptItem(current, { type: "message", id: message.id, turnId }),
    items,
  );
}

function upsertById<T extends { readonly id: string }>(
  values: readonly T[],
  value: T,
): readonly T[] {
  const index = values.findIndex((candidate) => candidate.id === value.id);
  if (index < 0) {
    return [...values, value];
  }

  return values.map((candidate, candidateIndex) =>
    candidateIndex === index ? value : candidate,
  );
}

function upsertManyById<T extends { readonly id: string }>(
  values: readonly T[],
  incoming: readonly T[],
): readonly T[] {
  return incoming.reduce<readonly T[]>(upsertById, values);
}

function turnStatusForTask(state: ChatTaskState): ChatTurnStatus {
  switch (state) {
    case "input-required":
      return "input-required";
    case "auth-required":
      return "auth-required";
    case "completed":
      return "completed";
    case "failed":
    case "rejected":
      return "failed";
    case "canceled":
      return "canceled";
    default:
      return "running";
  }
}

function updateTurn(
  turns: readonly ChatTurn[],
  turnId: TurnId,
  update: (turn: ChatTurn) => ChatTurn,
): readonly ChatTurn[] {
  return turns.map((turn) => (turn.id === turnId ? update(turn) : turn));
}

function addAssistantMessage(
  turn: ChatTurn,
  message: ChatMessage,
  occurredAt: string,
): ChatTurn {
  if (message.role !== "assistant") {
    return { ...turn, updatedAt: occurredAt };
  }

  return {
    ...turn,
    assistantMessageIds: appendUnique(turn.assistantMessageIds, message.id),
    updatedAt: occurredAt,
  };
}

function addTask(
  turn: ChatTurn,
  taskId: TaskId,
  status: ChatTurnStatus,
  occurredAt: string,
): ChatTurn {
  return {
    ...turn,
    taskIds: appendUnique(turn.taskIds, taskId),
    status,
    updatedAt: occurredAt,
  };
}

function addArtifact(
  turn: ChatTurn,
  artifactId: ArtifactRecordId,
  occurredAt: string,
): ChatTurn {
  return {
    ...turn,
    artifactIds: appendUnique(turn.artifactIds, artifactId),
    updatedAt: occurredAt,
  };
}

function appendMessageDelta(
  messages: readonly ChatMessage[],
  messageId: MessageId,
  text: string,
  occurredAt: string,
): readonly ChatMessage[] {
  const existing = messages.find((message) => message.id === messageId);
  if (!existing) {
    return [
      ...messages,
      {
        id: messageId,
        role: "assistant",
        parts: [{ type: "text", text }],
        createdAt: occurredAt,
        streaming: true,
      },
    ];
  }

  const parts = [...existing.parts];
  const lastPart = parts.at(-1);
  if (lastPart?.type === "text") {
    parts[parts.length - 1] = {
      ...lastPart,
      text: `${lastPart.text}${text}`,
    };
  } else {
    parts.push({ type: "text", text });
  }

  return upsertById(messages, { ...existing, parts, streaming: true });
}

function mergeArtifact(
  existing: ChatArtifact | undefined,
  incoming: ChatArtifact,
  append: boolean,
): ChatArtifact {
  if (!append || !existing) {
    return incoming;
  }

  const existingParts = [...existing.parts];
  const incomingParts = [...incoming.parts];
  const previous = existingParts.at(-1);
  const next = incomingParts[0];
  if (previous?.type === "text" && next?.type === "text") {
    existingParts[existingParts.length - 1] = {
      ...previous,
      text: `${previous.text}${next.text}`,
    };
    incomingParts.shift();
  }

  return {
    ...incoming,
    parts: [...existingParts, ...incomingParts],
  };
}

function withSeenEvent(
  state: ChatConversationState,
  event: ChatTransportEvent,
): ChatConversationState {
  return {
    ...state,
    seenEventIds: {
      ...state.seenEventIds,
      [event.eventId]: true,
    },
  };
}

function updateActiveRun(
  state: ChatConversationState,
  status: ChatTurnStatus,
  occurredAt: string,
): ChatConversationState {
  if (!state.activeRun) {
    return state;
  }

  return {
    ...state,
    activeRun: {
      ...state.activeRun,
      status,
      completedAt: occurredAt,
    },
  };
}

/** Prepend older whole tasks. Keep the current versions of any tasks updated during the request. */
export function prependContextTasks(
  current: ChatConversationState, older: ChatConversationState,
): ChatConversationState {
  const ids = new Set(Object.keys(older.tasks).filter((id) => !Object.hasOwn(current.tasks, id)));
  const tasks = Object.entries(older.tasks).filter(([id]) => ids.has(id));
  const artifacts = Object.entries(older.artifacts).filter(([, a]) => ids.has(a.taskId));
  const existing = new Set(current.messages.map((m) => m.id));
  const messages = older.messages.filter((m) => m.taskId && ids.has(m.taskId) && !existing.has(m.id));
  const messageIds = new Set(messages.map((m) => m.id));
  const artifactIds = new Set(artifacts.map(([id]) => id));
  const transcript = older.transcript.filter((item) =>
    (item.type === "task" ? ids : item.type === "artifact" ? artifactIds : messageIds).has(item.id));
  return { ...current, olderTasksPageToken: older.olderTasksPageToken,
    tasks: { ...Object.fromEntries(tasks), ...current.tasks },
    artifacts: { ...Object.fromEntries(artifacts), ...current.artifacts },
    messages: [...messages, ...current.messages], transcript: [...transcript, ...current.transcript] };
}

/**
 * Reduces one normalized transport event into renderer-facing conversation
 * state. Duplicate events and events from superseded requests are ignored.
 */
export function reduceChatConversation(
  state: ChatConversationState,
  event: ChatTransportEvent,
): ChatConversationState {
  if (state.seenEventIds[event.eventId]) {
    return state;
  }

  if (event.type === "run.started") {
    const existingTurn = state.turns.find((turn) => turn.id === event.turnId);
    const turn: ChatTurn = existingTurn
      ? {
          ...existingTurn,
          requestIds: appendUnique(existingTurn.requestIds, event.requestId),
          status: "running",
          updatedAt: event.occurredAt,
          error: undefined,
        }
      : {
          id: event.turnId,
          userMessageId: event.userMessage.id,
          requestIds: [event.requestId],
          assistantMessageIds: [],
          taskIds: [],
          artifactIds: [],
          status: "running",
          createdAt: event.occurredAt,
          updatedAt: event.occurredAt,
        };

    return withSeenEvent(
      {
        ...state,
        turns: upsertById(state.turns, turn),
        messages: upsertById(state.messages, event.userMessage),
        transcript: appendTranscriptItem(state.transcript, {
          type: "message",
          id: event.userMessage.id,
          turnId: event.turnId,
        }),
        activeRun: {
          requestId: event.requestId,
          turnId: event.turnId,
          attempt: event.attempt,
          status: "running",
          startedAt: event.occurredAt,
        },
      },
      event,
    );
  }

  if (state.activeRun?.requestId !== event.requestId) {
    return state;
  }

  if (
    state.activeRun.completedAt ||
    TERMINAL_RUN_STATUSES.has(state.activeRun.status)
  ) {
    return state;
  }

  if (event.type === "task.received" || event.type === "task.status-changed") {
    const turn = state.turns.find((candidate) => candidate.id === event.turnId);
    const status = turnStatusForTask(
      event.type === "task.received" ? event.task.status.state : event.state,
    );
    // Accept final content while draining, without reopening a finished task.
    if (turn && turn.status !== "running" && turn.status !== status) {
      return state;
    }
  }

  let next = withSeenEvent(state, event);

  const previousReply = (id: MessageId, turnId: TurnId) =>
    next.transcript.some((entry) => entry.id === id && earlierMessage(entry, turnId));

  switch (event.type) {
    case "message.received":
      if (previousReply(event.message.id, event.turnId)) return next;
      return {
        ...next,
        contextId: event.message.contextId ?? next.contextId,
        messages: upsertById(next.messages, event.message),
        transcript: appendTranscriptItem(next.transcript, {
          type: "message",
          id: event.message.id,
          turnId: event.turnId,
        }),
        turns: updateTurn(next.turns, event.turnId, (turn) =>
          addAssistantMessage(turn, event.message, event.occurredAt),
        ),
      };

    case "message.delta": {
      if (previousReply(event.messageId, event.turnId)) return next;
      const message = next.messages.find(
        (candidate) => candidate.id === event.messageId,
      ) ?? {
        id: event.messageId,
        role: "assistant" as const,
        parts: [],
        createdAt: event.occurredAt,
      };

      return {
        ...next,
        messages: appendMessageDelta(
          next.messages,
          event.messageId,
          event.text,
          event.occurredAt,
        ),
        transcript: appendTranscriptItem(next.transcript, {
          type: "message",
          id: event.messageId,
          turnId: event.turnId,
        }),
        turns: updateTurn(next.turns, event.turnId, (turn) =>
          addAssistantMessage(turn, message, event.occurredAt),
        ),
      };
    }

    case "task.received": {
      const status = turnStatusForTask(event.task.status.state);
      const previousMessages = new Map(next.messages.map((message) => [message.id, message]));
      const priorMessages = new Set(next.transcript.flatMap((item) =>
        earlierMessage(item, event.turnId)
          ? [item.id] : [],
      ));
      const statusMessage = event.task.status.message;
      const taskMessages = event.task.history.filter((message) => !priorMessages.has(message.id)).map((message) => {
        const statusOnly = message.statusOnly || previousMessages.get(message.id)?.statusOnly ||
          (event.task.status.state !== "completed" && message.id === statusMessage?.id);
        return statusOnly ? { ...message, statusOnly: true } : message;
      });
      if (statusMessage && !priorMessages.has(statusMessage.id) && !taskMessages.some((message) => message.id === statusMessage.id)) {
        taskMessages.push({
          ...statusMessage,
          statusOnly: statusMessage.statusOnly || previousMessages.get(statusMessage.id)?.statusOnly ||
            event.task.status.state !== "completed",
        });
      }
      const transcript = appendTranscriptItem(
        appendMessageItems(next.transcript, taskMessages, event.turnId),
        { type: "task", id: event.task.id },
      );
      next = {
        ...next,
        contextId: event.task.contextId || next.contextId,
        tasks: { ...next.tasks, [event.task.id]: event.task },
        messages: upsertManyById(next.messages, taskMessages),
        transcript,
        turns: updateTurn(next.turns, event.turnId, (turn) => {
          const withTask = addTask(
            turn,
            event.task.id,
            status,
            event.occurredAt,
          );
          return taskMessages.reduce(
            (current, message) =>
              addAssistantMessage(current, message, event.occurredAt),
            withTask,
          );
        }),
      };
      return next;
    }

    case "task.status-changed": {
      const existingTask = next.tasks[event.taskId];
      const status = turnStatusForTask(event.state);
      const task = existingTask
        ? {
            ...existingTask,
            contextId: event.contextId,
            status: {
              ...existingTask.status,
              state: event.state,
              message: event.message ?? existingTask.status.message,
              timestamp: event.occurredAt,
            },
          }
        : {
            id: event.taskId,
            contextId: event.contextId,
            status: {
              state: event.state,
              message: event.message,
              timestamp: event.occurredAt,
            },
            history: [],
            artifactIds: [],
          };

      const visibleMessage = event.message && !previousReply(event.message.id, event.turnId)
        ? event.message : undefined;
      const transcript = appendTranscriptItem(
        visibleMessage
          ? appendTranscriptItem(next.transcript, {
              type: "message",
              id: visibleMessage.id,
              turnId: event.turnId,
            })
          : next.transcript,
        { type: "task", id: event.taskId },
      );
      next = {
        ...next,
        contextId: event.contextId || next.contextId,
        tasks: { ...next.tasks, [event.taskId]: task },
        messages: visibleMessage
          ? upsertById(next.messages, {
              ...visibleMessage,
              statusOnly: visibleMessage.statusOnly || event.state !== "completed",
            })
          : next.messages,
        transcript,
        turns: updateTurn(next.turns, event.turnId, (turn) => {
          const withTask = addTask(
            turn,
            event.taskId,
            status,
            event.occurredAt,
          );
          return visibleMessage
            ? addAssistantMessage(withTask, visibleMessage, event.occurredAt)
            : withTask;
        }),
      };
      return next;
    }

    case "artifact.updated": {
      const incoming = event.artifact;
      const responseArtifact = ["aion:assistant-answer", "aion:stream-delta", "stream_delta"].includes(incoming.artifactId);
      const previous = responseArtifact && next.transcript.find((item) =>
        item.type === "artifact" && item.id === incoming.id,
      );
      const reused = previous && (previous.source === "context" ||
        (previous.turnId !== undefined && previous.turnId !== event.turnId));
      const id = reused ? JSON.stringify([incoming.id, event.turnId]) : incoming.id;
      const artifactTask = next.tasks[incoming.taskId];
      let existing = next.artifacts[id];
      if (!existing && event.append && previous && previous.source === "context") {
        const turn = next.turns.find((candidate) => candidate.id === event.turnId);
        // Continue the stored partial only when resuming its original request.
        if (next.transcript.some((item) => item.type === "message" &&
            item.source === "context" && item.id === turn?.userMessageId)) {
          existing = next.artifacts[incoming.id];
        }
      }
      const artifact = mergeArtifact(existing, { ...incoming, id }, event.append);
      return {
        ...next,
        contextId: event.artifact.contextId || next.contextId,
        artifacts: { ...next.artifacts, [artifact.id]: artifact },
        transcript: appendTranscriptItem(next.transcript, {
          type: "artifact",
          id: artifact.id,
          turnId: event.turnId,
        }),
        tasks: artifactTask
          ? {
              ...next.tasks,
              [event.artifact.taskId]: {
                ...artifactTask,
                artifactIds: appendUnique(
                  id === incoming.id ? artifactTask.artifactIds : artifactTask.artifactIds.filter((key) => {
                    const previous = next.artifacts[key];
                    return !previous || previous.taskId !== incoming.taskId || previous.artifactId !== incoming.artifactId;
                  }),
                  artifact.id,
                ),
              },
            }
          : next.tasks,
        turns: updateTurn(next.turns, event.turnId, (turn) =>
          addArtifact(turn, artifact.id, event.occurredAt),
        ),
      };
    }

    case "run.completed": {
      const turn = next.turns.find(
        (candidate) => candidate.id === next.activeRun!.turnId,
      );
      // Stream completion preserves a failed, canceled, or interrupted task.
      const status = !turn || turn.status === "running"
        ? "completed" : turn.status;
      next = updateActiveRun(next, status, event.occurredAt);
      return {
        ...next,
        turns: updateTurn(next.turns, next.activeRun!.turnId, (turn) => ({
          ...turn,
          status,
          updatedAt: event.occurredAt,
        })),
      };
    }

    case "run.failed":
      next = updateActiveRun(next, "failed", event.occurredAt);
      return {
        ...next,
        activeRun: { ...next.activeRun!, error: event.error },
        turns: updateTurn(next.turns, next.activeRun!.turnId, (turn) => ({
          ...turn,
          status: "failed",
          error: event.error,
          updatedAt: event.occurredAt,
        })),
      };

    case "run.canceled":
      next = updateActiveRun(next, "canceled", event.occurredAt);
      return {
        ...next,
        turns: updateTurn(next.turns, next.activeRun!.turnId, (turn) => ({
          ...turn,
          status: "canceled",
          updatedAt: event.occurredAt,
        })),
      };
  }
}
