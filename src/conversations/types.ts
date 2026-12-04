import type { ChatConversationState, ContextId } from "../model";

/** Current persisted conversation-snapshot schema version. */
export const AION_CONVERSATION_SNAPSHOT_VERSION = 1 as const;

/** Safe, serializable state for one agent and A2A context. */
export interface AionConversationSnapshot {
  readonly version: typeof AION_CONVERSATION_SNAPSHOT_VERSION;
  readonly agentId: string;
  readonly contextId: ContextId;
  readonly title: string;
  readonly preview?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly conversation: ChatConversationState;
  /** Locally created thread whose context has yet to be confirmed by the server. */
  readonly localDraft?: true;
}

/** Lightweight list projection for one locally known conversation. */
export interface AionConversationSummary {
  readonly agentId: string;
  readonly contextId: ContextId;
  readonly title: string;
  /** Authorized server metadata, kept outside persisted local snapshots. */
  readonly generatedTitle?: string | null;
  readonly generatedSummary?: string | null;
  /** True while a locally created thread is awaiting server confirmation. */
  readonly localDraft?: true;
  readonly preview?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

/** Local persistence boundary keyed by agent and A2A context. */
export interface AionConversationStore {
  /**
   * Lists cached conversations for one agent, newest first.
   *
   * @param agentId Selected chat-agent identifier.
   * @return Safe summaries ordered by latest activity.
   */
  list(agentId: string): Promise<readonly AionConversationSummary[]>;

  /**
   * Loads one cached conversation.
   *
   * @param agentId Selected chat-agent identifier.
   * @param contextId A2A context identifier.
   * @return The snapshot, or `null` when it is not cached.
   */
  load(
    agentId: string,
    contextId: ContextId,
  ): Promise<AionConversationSnapshot | null>;

  /**
   * Saves one safe conversation snapshot. Once this context is confirmed,
   * an older draft write must preserve that confirmation.
   *
   * @param agentId Selected chat-agent identifier.
   * @param snapshot Safe snapshot for that agent.
   * @return Completion after the snapshot is durable in this store.
   */
  save(
    agentId: string,
    snapshot: AionConversationSnapshot,
  ): Promise<void>;

  /**
   * Clears the local-draft marker on existing entries without replacing their
   * contents. Shared stores can implement this as a single storage mutation.
   */
  confirmDrafts?(agentId: string, contextIds: ReadonlySet<ContextId>): Promise<void>;

  /**
   * Removes only the locally cached conversation.
   *
   * @param agentId Selected chat-agent identifier.
   * @param contextId A2A context identifier.
   * @return Completion after the local cache entry is removed.
   */
  remove(agentId: string, contextId: ContextId): Promise<void>;
}

/** Options used when deriving a safe snapshot from live chat state. */
export interface AionConversationSnapshotOptions {
  /** Retains local recovery until the server confirms this context. */
  readonly localDraft?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}
