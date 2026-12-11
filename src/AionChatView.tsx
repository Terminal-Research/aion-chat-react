/*
 * Controlled view composition adapted from CopilotKit's chat view:
 * packages/react-core/src/v2/components/chat/CopilotChatView.tsx
 * pinned at 65bd05e3682ced8f424023f75627f8f833e52745 (MIT).
 */
import { type HTMLAttributes, useMemo } from "react";

import type { AionLinkPreviewSource } from "./link-preview";

import {
  AionChatComposer,
  type AionChatComposerProps,
} from "./AionChatComposer";
import { AionChatError, type AionChatErrorProps } from "./AionChatActivity";
import {
  AionResponseActivity,
  type AionResponseActivityProps,
} from "./motion/AionActivityIndicator";
import type {
  AionChatTranscriptEntry,
  AionChatTranscriptSlots,
} from "./AionChatTranscript";
import { AionChatTranscript } from "./AionChatTranscript";
import type { ChatTaskState } from "./model";
import { isMessageActionPart } from "./a2a/message-action";
import { useAionChat } from "./hooks";
import type { AionSlotValue } from "./slots";
import type { AionChatResponseMetadata } from "./AionChatResponseActions";

const HIDDEN_TASK_ACTIVITY_STATES: ReadonlySet<ChatTaskState> = new Set([
  "submitted",
  "working",
  "completed",
]);

// GetContext supplies the reply in history. These artifacts carry a copy
// of the answer, stream state, or a delivery instruction.
const HIDDEN_CONTEXT_ARTIFACTS: ReadonlySet<string> = new Set([
  "aion:assistant-answer",
  "aion:stream-delta",
  "stream_delta",
  "aion:thinking-delta",
  "aion:context-delta",
  "aion:reaction",
  "aion:voice-backchannel",
]);

type ComposerOwnedProps =
  | "value"
  | "status"
  | "canSend"
  | "readOnly"
  | "readOnlyReason"
  | "attachments"
  | "onChange"
  | "onSelectAttachments"
  | "onRemoveAttachment"
  | "onSend"
  | "onStop";

/** Typed replacement components accepted by the inline chat view. */
export interface AionChatViewSlots extends AionChatTranscriptSlots {
  readonly composer?: AionSlotValue<AionChatComposerProps, ComposerOwnedProps>;
  readonly error?: AionSlotValue<AionChatErrorProps, "error" | "onRetry">;
  readonly responseActivity?: AionSlotValue<
    AionResponseActivityProps,
    "conversation"
  >;
}

/** Props for the transport-backed inline chat surface. */
export interface AionChatViewProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  readonly slots?: AionChatViewSlots;
  readonly onLoadOlderTasks?: () => void;
  readonly loadingOlderTasks?: boolean;
  /** Enables previews below completed responses. */
  readonly linkPreviewSource?: AionLinkPreviewSource;
}

/** Inline chat surface backed by the nearest Aion chat provider. */
export function AionChatView({
  slots = {},
  onLoadOlderTasks,
  loadingOlderTasks,
  linkPreviewSource,
  className,
  ...props
}: AionChatViewProps) {
  const { state, actions, meta } = useAionChat();
  const Composer = slots.composer?.component ?? AionChatComposer;
  const ErrorComponent = slots.error?.component ?? AionChatError;
  const ResponseActivityComponent =
    slots.responseActivity?.component ?? AionResponseActivity;
  const activeTurn = state.conversation.turns.find(
    (turn) => turn.id === state.conversation.activeRun?.turnId,
  );
  const error = state.conversation.activeRun?.error;
  const composerStatus = meta.isRunning
    ? "running"
    : meta.isUploading
      ? "uploading"
      : "idle";
  const readOnlyReason =
    state.agent?.availability === "unavailable"
      ? state.agent.unavailableReason?.trim() ||
        "This agent is currently unavailable."
      : undefined;
  const transcriptEntries = useMemo(() => {
    const activeRun = state.conversation.activeRun;
    const streamingMessageIds = new Set(
      activeRun?.status === "running"
        ? activeTurn?.assistantMessageIds
        : undefined,
    );
    const messagesById = new Map(
      state.conversation.messages.map((message) => [message.id, message]),
    );
    const turnsByAssistantMessageId = new Map(
      state.conversation.turns.flatMap((turn) =>
        turn.assistantMessageIds.map((messageId) => [messageId, turn] as const),
      ),
    );
    const seenArtifactIds = new Set<string>();
    return state.conversation.transcript.flatMap<AionChatTranscriptEntry>(
      (item) => {
        if (item.type === "message") {
          const message = messagesById.get(item.id);
          const turn = turnsByAssistantMessageId.get(item.id);
          const inferredTaskId =
            turn?.taskIds.length === 1 ? turn.taskIds[0] : undefined;
          const taskId = message?.taskId ?? inferredTaskId;
          const responseMetadata: AionChatResponseMetadata = {
            contextId:
              message?.contextId ??
              (taskId
                ? state.conversation.tasks[taskId]?.contextId
                : undefined) ??
              state.conversation.contextId,
            taskId,
          };
          return message
            ? [
                {
                  type: "message" as const,
                  source: item.source,
                  turnId: item.turnId,
                  message,
                  streaming: streamingMessageIds.has(message.id) && message.streaming === true,
                  responseMetadata,
                },
              ]
            : [];
        }
        if (item.type === "artifact") {
          const artifact = state.conversation.artifacts[item.id];
          if (!artifact || seenArtifactIds.has(item.id)) return [];
          const restored = item.source === "context";
          if (restored && HIDDEN_CONTEXT_ARTIFACTS.has(artifact.artifactId)) return [];

          // A resumed task can repeat a restored output. Both entries point
          // to its latest contents, so keep its original position.
          seenArtifactIds.add(item.id);
          let output = artifact;
          if (restored) {
            const parts = artifact.parts.filter((part) => !isMessageActionPart(part));
            if (parts.length === 0) return [];
            if (parts.length !== artifact.parts.length) output = { ...artifact, parts };
          }
          return [{
            type: "artifact", source: item.source, turnId: item.turnId, artifact: output,
          }];
        }
        if (item.source === "context") return [];
        const task = state.conversation.tasks[item.id];
        return task && !HIDDEN_TASK_ACTIVITY_STATES.has(task.status.state)
          ? [{ type: "task" as const, task }]
          : [];
      },
    );
  }, [
    activeTurn,
    state.conversation.artifacts,
    state.conversation.activeRun,
    state.conversation.messages,
    state.conversation.contextId,
    state.conversation.tasks,
    state.conversation.transcript,
    state.conversation.turns,
  ]);

  return (
    <section
      className={["aion-chat", className].filter(Boolean).join(" ")}
      aria-label={state.agent ? `Chat with ${state.agent.title}` : "Agent chat"}
      {...props}
    >
      {state.conversation.olderTasksPageToken && onLoadOlderTasks && (
        <button type="button" disabled={loadingOlderTasks} onClick={onLoadOlderTasks}>
          {loadingOlderTasks ? "Loading older messages…" : "Load older messages"}
        </button>
      )}
      <AionChatTranscript
        key={state.conversation.id}
        activeTurn={activeTurn}
        linkPreviewSource={linkPreviewSource}
        entries={transcriptEntries}
        agentTitle={state.agent?.title}
        slots={slots}
      />
      <ResponseActivityComponent
        {...slots.responseActivity?.props}
        conversation={state.conversation}
      />
      {error && (
        <ErrorComponent
          {...slots.error?.props}
          error={error}
          onRetry={meta.canRetry ? () => void actions.retry() : undefined}
        />
      )}
      <Composer
        {...slots.composer?.props}
        value={state.draft}
        status={composerStatus}
        canSend={meta.canSend}
        readOnly={Boolean(readOnlyReason)}
        readOnlyReason={readOnlyReason}
        attachments={state.attachments}
        onChange={actions.setDraft}
        onSelectAttachments={actions.addAttachments}
        onRemoveAttachment={actions.removeAttachment}
        onSend={() => void actions.send()}
        onStop={actions.stop}
      />
    </section>
  );
}
