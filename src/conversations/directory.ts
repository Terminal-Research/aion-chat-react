import { normalizeAionResponse } from "../a2a/normalize";
import type {
  ChatAgent,
  ChatArtifact,
  ChatConversationState,
  ChatMessage,
  ChatTask,
  ChatTranscriptItem,
  ContextId,
} from "../model";
import { AionConversationDirectoryError } from "./directory-error";

export {
  AionConversationDirectoryError,
  type AionConversationDirectoryErrorCode,
} from "./directory-error";

/** Options for one ordered page of remote contexts. */
export interface AionConversationDirectoryListOptions {
  readonly offset?: number;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** Options for loading one remote context. */
export interface AionConversationDirectoryLoadOptions {
  readonly pageSize?: number;
  readonly pageToken?: string;
  readonly signal?: AbortSignal;
}

/** Options for deleting one caller-owned remote context. */
export interface AionConversationDirectoryDeleteOptions {
  readonly signal?: AbortSignal;
}

/** One most-recent-first page returned by the remote directory. */
export interface AionConversationDirectoryPage {
  readonly contexts: readonly AionRemoteContextSummary[];
  readonly nextOffset?: number;
}

/** Lightweight remote context metadata used by conversation navigation. */
export interface AionRemoteContextSummary {
  readonly contextId: ContextId;
  readonly lastActivityAt: string;
  /** Authorized generated metadata; null or omission means no override. */
  readonly title?: string | null;
  readonly summary?: string | null;
  /** Persisted generated-text version, independent of task activity. */
  readonly summaryUpdatedAt?: string | null;
}

/** One hydrated remote conversation and its authoritative activity time. */
export interface AionRemoteConversation {
  readonly conversation: ChatConversationState;
  readonly lastActivityAt: string;
  readonly title?: string | null;
  readonly summary?: string | null;
  /** Persisted generated-text version, absent when policy suppresses it. */
  readonly summaryUpdatedAt?: string | null;
}

/** Caller-scoped remote context management boundary. */
export interface AionConversationDirectory {
  /** Lists one ordered page of contexts visible for the selected agent. */
  list(
    agent: ChatAgent,
    options?: AionConversationDirectoryListOptions,
  ): Promise<AionConversationDirectoryPage>;

  /** Loads one caller-visible remote conversation. */
  load(
    agent: ChatAgent,
    contextId: ContextId,
    options?: AionConversationDirectoryLoadOptions,
  ): Promise<AionRemoteConversation>;

  /**
   * Deletes a remote context, resolving only after server confirmation.
   * Omit for read-only directories; local removal is not a substitute.
   */
  delete?(
    agent: ChatAgent,
    contextId: ContextId,
    options?: AionConversationDirectoryDeleteOptions,
  ): Promise<void>;
}

/** Validated paging values sent to Aion's GetContexts extension. */
export interface AionConversationDirectoryPageRequest {
  readonly offset: number;
  readonly limit: number;
}

type UnknownRecord = Record<string, unknown>;

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

function record(value: unknown): UnknownRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function invalidResponse(): AionConversationDirectoryError {
  return new AionConversationDirectoryError(
    "invalid_response",
    "The Aion conversation directory returned an invalid response.",
    false,
  );
}

function errorForCode(
  code: string | number,
  retryable?: boolean,
): AionConversationDirectoryError {
  if (code === 1000) {
    return new AionConversationDirectoryError(
      "context_not_found", "The conversation no longer exists.", false,
    );
  }
  if (code === 1001) {
    return new AionConversationDirectoryError(
      "deletion_in_progress",
      "Deletion is still in progress. Retry shortly to check completion.",
      true,
    );
  }
  if (code === 1002) {
    return new AionConversationDirectoryError(
      "context_not_deletable",
      "The conversation could not be deleted because its tasks could not be canceled.",
      false,
    );
  }
  if (code === -32010 || code === "authentication_required") {
    return new AionConversationDirectoryError(
      "authentication_required",
      "Authentication is required to access remote conversations.",
      false,
    );
  }
  if (code === -32011 || code === "access_denied") {
    return new AionConversationDirectoryError(
      "access_denied",
      "Access to the remote conversation was denied.",
      false,
    );
  }
  if (
    code === -32601 ||
    code === -32004 ||
    code === "unsupported_operation"
  ) {
    return new AionConversationDirectoryError(
      "unsupported",
      "The selected agent does not support this conversation operation.",
      false,
    );
  }
  return new AionConversationDirectoryError(
    "directory_failed",
    "The remote conversation request could not be completed.",
    retryable ??
      (code === "directory_failed" || code === -32603 || code === -32012),
  );
}

function abortError(value: unknown): value is DOMException {
  return (
    value instanceof DOMException &&
    value.name === "AbortError"
  );
}

/** Converts adapter failures into the shared redaction-safe error contract. */
export function toAionConversationDirectoryError(
  value: unknown,
): Error | DOMException {
  if (value instanceof AionConversationDirectoryError || abortError(value)) {
    return value;
  }
  if (value instanceof SyntaxError) {
    return invalidResponse();
  }
  const candidate = record(value);
  const chatError = record(candidate?.chatError);
  const code = chatError?.code;
  if (typeof code === "string" || typeof code === "number") {
    return errorForCode(
      code,
      typeof chatError?.retryable === "boolean"
        ? chatError.retryable
        : undefined,
    );
  }
  const candidateCode = candidate?.code;
  if (
    typeof candidateCode === "string" ||
    typeof candidateCode === "number"
  ) {
    const data = record(candidate?.data);
    return errorForCode(
      candidateCode,
      typeof data?.retryable === "boolean" ? data.retryable : undefined,
    );
  }
  const message =
    typeof candidate?.message === "string"
      ? candidate.message.toLowerCase()
      : "";
  if (/authentication|required|unauthenticated|\b401\b|jwt/u.test(message)) {
    return errorForCode("authentication_required");
  }
  if (/access[_ -]?denied|forbidden|\b403\b/u.test(message)) {
    return errorForCode("access_denied");
  }
  if (/unsupported|method not found/u.test(message)) {
    return errorForCode("unsupported_operation");
  }
  return errorForCode("directory_failed");
}

/** Validates and defaults one remote-directory page request. */
export function normalizeAionConversationDirectoryPageRequest(
  options: AionConversationDirectoryListOptions = {},
): AionConversationDirectoryPageRequest {
  const offset = options.offset ?? 0;
  const limit = options.limit ?? DEFAULT_PAGE_SIZE;
  if (
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_PAGE_SIZE
  ) {
    throw new Error(
      "Conversation directory paging requires offset >= 0 and limit 1-100.",
    );
  }
  return { offset, limit };
}

function validTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !Number.isNaN(Date.parse(value))
  );
}

/** Rejects mismatched or incomplete deletion acknowledgements. */
export function assertAionContextDeleted(
  value: unknown,
  contextId: ContextId,
): void {
  const confirmation = record(value);
  if (!confirmation || confirmation.contextId !== contextId ||
    Object.keys(confirmation).length !== 1) throw invalidResponse();
}

function generatedMetadata(value: UnknownRecord | undefined) {
  const updatedAt = value?.summaryUpdatedAt;
  if (updatedAt != null && !validTimestamp(updatedAt)) throw invalidResponse();
  return {
    ...(value && "title" in value
      ? { title: nonEmptyString(value.title) ?? null }
      : {}),
    ...(value && "summary" in value
      ? { summary: nonEmptyString(value.summary) ?? null }
      : {}),
    ...(value && "summaryUpdatedAt" in value
      ? { summaryUpdatedAt: updatedAt }
      : {}),
  };
}

/** Normalizes the raw GetContexts result into one ordered page. */
export function normalizeAionContextSummaries(
  value: unknown,
  page: AionConversationDirectoryPageRequest,
): AionConversationDirectoryPage {
  if (!Array.isArray(value)) {
    throw invalidResponse();
  }
  const contexts = value.map((item) => {
    const summary = record(item);
    const contextId = nonEmptyString(summary?.contextId);
    const lastActivityAt = summary?.lastActivityAt;
    if (!contextId || !validTimestamp(lastActivityAt)) {
      throw invalidResponse();
    }
    return { contextId, lastActivityAt, ...generatedMetadata(summary) };
  });
  if (
    new Set(contexts.map(({ contextId }) => contextId)).size !==
    contexts.length
  ) {
    throw invalidResponse();
  }
  return {
    contexts,
    nextOffset:
      contexts.length === page.limit
        ? page.offset + contexts.length
        : undefined,
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Request complete tasks and the artifacts needed to restore chat replies. */
export function contextTaskRequest(contextId: ContextId, options: AionConversationDirectoryLoadOptions) {
  const { pageSize, pageToken } = options;
  if (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)) {
    throw new RangeError("GetContext pageSize must be between 1 and 100.");
  }
  return { contextId, includeArtifacts: true,
    ...(pageSize === undefined ? {} : { pageSize }), ...(pageToken ? { pageToken } : {}) };
}

/** Normalize each persisted task through the same A2A task decoder used for live responses. */
export function normalizeAionRemoteConversation(
  value: unknown,
  agent: ChatAgent,
  requestedContextId: ContextId,
  createId: () => string,
): AionRemoteConversation {
  const page = record(value);
  const lastActivityAt = page?.lastActivityAt;
  if (!page || page.contextId !== requestedContextId || !Array.isArray(page.tasks) ||
      typeof page.nextPageToken !== "string" || !validTimestamp(lastActivityAt)) throw invalidResponse();

  const tasks = new Map<string, ChatTask>();
  const artifacts = new Map<string, ChatArtifact>();
  const messages: ChatMessage[] = [];
  const transcript: ChatTranscriptItem[] = [];
  for (const raw of page.tasks) {
    const wire = record(raw);
    const id = nonEmptyString(wire?.id);
    if (!wire || !id || tasks.has(id) || wire.contextId !== requestedContextId ||
        !record(wire.status) || !Array.isArray(wire.history) ||
        (wire.artifacts !== undefined && !Array.isArray(wire.artifacts))) throw invalidResponse();
    const events = normalizeAionResponse({ task: wire }, {
      requestId: id, turnId: id, occurredAt: lastActivityAt, createEventId: createId,
    });
    const task = events.find((e) => e.type === "task.received")?.task;
    if (!task) throw invalidResponse();
    tasks.set(id, task);
    const owned = events.flatMap((e) => e.type === "artifact.updated" ? [e.artifact] : []);
    const prompt = task.status.message;
    const showPrompt = prompt && ["input-required", "auth-required"].includes(task.status.state) &&
      !task.history.some((message) => message.id === prompt.id);
    const displayed = showPrompt ? [...task.history, prompt] : task.history;
    for (const message of displayed) {
      messages.push(message);
      transcript.push({ type: "message", id: message.id, source: "context" });
    }
    for (const artifact of owned) {
      artifacts.set(artifact.id, artifact);
      transcript.push({ type: "artifact", id: artifact.id, source: "context" });
    }
    transcript.push({ type: "task", id, source: "context" });
  }
  return { lastActivityAt, ...generatedMetadata(page), conversation: {
    id: requestedContextId, contextId: requestedContextId, agent, turns: [], messages, transcript,
    tasks: Object.fromEntries(tasks), artifacts: Object.fromEntries(artifacts), seenEventIds: {},
    olderTasksPageToken: page.nextPageToken || undefined,
  } };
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

/** Unwraps a JSON-RPC directory response or throws a typed failure. */
export function aionConversationDirectoryResult(
  value: unknown,
  requestId: string,
): unknown {
  const response = record(value);
  if (!response || response.id !== requestId) {
    throw invalidResponse();
  }
  const error = record(response.error);
  if (error) {
    const code = error.code;
    if (typeof code !== "number") {
      throw invalidResponse();
    }
    const data = record(error.data);
    throw errorForCode(
      code,
      typeof data?.retryable === "boolean" ? data.retryable : undefined,
    );
  }
  if (!("result" in response)) {
    throw invalidResponse();
  }
  return response.result;
}
