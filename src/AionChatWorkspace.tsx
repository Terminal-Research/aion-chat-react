import {
  type HTMLAttributes,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { AionLinkPreviewSource } from "./link-preview";

import {
  AionChatProvider,
  type AionChatProviderProps,
} from "./AionChatProvider";
import { AionChatView, type AionChatViewProps } from "./AionChatView";
import { AionChatDeleteConversationDialog } from "./AionChatDeleteConversationDialog";
import type { AionAttachmentUploader } from "./attachments";
import type { AionAgentCatalog, AionAgentCatalogEntry } from "./catalog";
import type { AionConversationDirectory } from "./conversations/directory";
import {
  createInMemoryAionConversationStore,
} from "./conversations/memory-store";
import { useAionConversations } from "./conversations/useAionConversations";
import type { AionConversationUpdatesSource } from "./conversations/updates/types";
import {
  ConversationUpdatesProvider,
  ConversationMetadataRefresh,
} from "./conversations/updates/ConversationUpdatesProvider";
import { useConversationUpdatesContext } from "./conversations/updates/context";
import { selectConversationMetadata } from "./conversations/updates/selectors";
import type {
  AionConversationStore,
  AionConversationSummary,
} from "./conversations/types";
import type {
  ChatAgent,
  ChatConversationState,
  ChatMessage,
  ChatPart,
  ContextId,
} from "./model";
import type { AionAgentProfileSource } from "./profile";
import {
  AionChatNavigator,
  type AionChatNavigatorView,
} from "./navigation/AionChatNavigator";
import { AionChatWorkspaceHeader } from "./navigation/AionChatWorkspaceHeader";
import type { AionChatTransport } from "./transport";
import { useAionAgentCatalog } from "./useAionAgentCatalog";

const AionAgentProfileDialog = lazy(() =>
  import("./AionAgentProfile").then((module) => ({
    default: module.AionAgentProfileDialog,
  })),
);

/** Candidate text supplied to a host-owned local command handler. */
export interface AionChatLocalCommandContext {
  readonly text: string;
  readonly agent: ChatAgent;
  readonly conversation: ChatConversationState;
}

/** Local workspace action returned by a host-owned command handler. */
export type AionChatLocalCommandResult =
  | { readonly type: "handled" }
  | { readonly type: "new-conversation" }
  | { readonly type: "message"; readonly text: string };

/** Configuration for the contained catalog, conversations, and chat view. */
export interface AionChatWorkspaceProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "onError"> {
  readonly transport: AionChatTransport;
  readonly catalog?: AionAgentCatalog;
  readonly conversationStore?: AionConversationStore;
  readonly conversationDirectory?: AionConversationDirectory;
  /** Optional principal-wide metadata feed, independent of the selected thread. */
  readonly conversationUpdatesSource?: AionConversationUpdatesSource;
  readonly fixedAgent?: ChatAgent;
  readonly fixedContextId?: ContextId;
  /** Controls catalog selection by identity; null selects the Aion list. */
  readonly selectedAgentIdentityId?: string | null;
  /** Opens a conversation in the navigator. Pass null to show the agent's thread list without a selection. */
  readonly selectedContextId?: ContextId | null;
  readonly startNewConversation?: boolean;
  readonly showNavigator?: boolean;
  /** IANA timezone used to display conversation activity. */
  readonly timeZone?: string;
  readonly attachmentUploader?: AionAttachmentUploader;
  readonly chatViewProps?: AionChatViewProps;
  /** Enables the built-in lazy identity profile for selected catalog entries. */
  readonly agentProfileSource?: AionAgentProfileSource;
  /** Enables public link previews below completed responses. */
  readonly linkPreviewSource?: AionLinkPreviewSource;
  /** Overrides the production Aion application root used by profile links. */
  readonly agentProfileAppBaseUrl?: string;
  readonly onAgentChange?: (
    agent: ChatAgent | undefined,
    entry?: AionAgentCatalogEntry,
  ) => void;
  /** Overrides the built-in profile action with a host-owned profile view. */
  readonly onViewAgentProfile?: (entry: AionAgentCatalogEntry) => void;
  readonly onContextChange?: (contextId: ContextId | undefined) => void;
  readonly onConversationChange?: (state: ChatConversationState) => void;
  /** Overrides the themed confirmation for server deletion or local removal. */
  readonly confirmRemoveConversation?: (
    summary: AionConversationSummary,
  ) => boolean | Promise<boolean>;
  readonly onRunStart?: AionChatProviderProps["onRunStart"];
  readonly onRunEnd?: AionChatProviderProps["onRunEnd"];
  readonly onError?: AionChatProviderProps["onError"];
  /** Handles host-defined text commands before they reach the transport. */
  readonly onLocalCommand?: (
    context: AionChatLocalCommandContext,
  ) => AionChatLocalCommandResult | undefined;
  readonly createId?: () => string;
  readonly now?: () => string;
}

function defaultCreateId(): string {
  return globalThis.crypto.randomUUID();
}

function defaultNow(): string {
  return new Date().toISOString();
}

function localMessage(
  conversation: ChatConversationState,
  text: string,
  createId: () => string,
  now: () => string,
): ChatConversationState {
  const message: ChatMessage = {
    id: createId(),
    role: "system",
    parts: [{ type: "text", text }],
    contextId: conversation.contextId,
    createdAt: now(),
  };
  return {
    ...conversation,
    messages: [...conversation.messages, message],
    transcript: [
      ...conversation.transcript,
      { type: "message", id: message.id },
    ],
  };
}

function commandText(parts: readonly ChatPart[]): string | undefined {
  return parts.length === 1 && parts[0]?.type === "text"
    ? parts[0].text.trim()
    : undefined;
}

function configurationError(
  fixedAgent: ChatAgent | undefined,
  fixedContextId: string | undefined,
  selectedAgentIdentityId: string | null | undefined,
  startNewConversation: boolean,
  catalog: AionAgentCatalog | undefined,
): void {
  if (!fixedAgent && !catalog) {
    throw new Error("AionChatWorkspace requires a catalog or fixedAgent.");
  }
  if (fixedContextId && !fixedAgent) {
    throw new Error("fixedContextId requires fixedAgent.");
  }
  if (fixedContextId && startNewConversation) {
    throw new Error(
      "fixedContextId and startNewConversation cannot be combined.",
    );
  }
  if (fixedAgent && selectedAgentIdentityId !== undefined) {
    throw new Error(
      "selectedAgentIdentityId cannot be combined with fixedAgent.",
    );
  }
}

function preferredIdentityEntry(
  entries: readonly AionAgentCatalogEntry[],
  identityId: string,
): AionAgentCatalogEntry | undefined {
  const matches = entries.filter((entry) => entry.identityId === identityId);
  return matches.find((entry) => entry.agent.availability === "available") ??
    matches[0];
}

/**
 * Composes the default one-panel navigator with the shared inline chat view.
 */
export function AionChatWorkspace({
  conversationUpdatesSource,
  ...props
}: AionChatWorkspaceProps) {
  return (
    <ConversationUpdatesProvider
      source={conversationUpdatesSource}
      directory={props.conversationDirectory}
    >
      <AionChatWorkspaceContent {...props} />
    </ConversationUpdatesProvider>
  );
}

function AionChatWorkspaceContent({
  transport,
  catalog,
  conversationStore,
  conversationDirectory: untrackedDirectory,
  fixedAgent,
  fixedContextId,
  selectedAgentIdentityId,
  selectedContextId,
  startNewConversation = false,
  showNavigator,
  timeZone,
  attachmentUploader,
  chatViewProps,
  agentProfileSource,
  linkPreviewSource,
  agentProfileAppBaseUrl,
  onAgentChange,
  onViewAgentProfile,
  onContextChange,
  onConversationChange,
  confirmRemoveConversation,
  onRunStart,
  onRunEnd,
  onError,
  onLocalCommand,
  createId,
  now,
  className,
  ...props
}: AionChatWorkspaceProps) {
  const conversationUpdates = useConversationUpdatesContext();
  const conversationDirectory =
    conversationUpdates?.directory ?? untrackedDirectory;
  configurationError(
    fixedAgent,
    fixedContextId,
    selectedAgentIdentityId,
    startNewConversation,
    catalog,
  );
  const defaultStore = useMemo(
    () => createInMemoryAionConversationStore(),
    [],
  );
  const store = conversationStore ?? defaultStore;
  const modelId = createId ?? defaultCreateId;
  const currentTime = now ?? defaultNow;
  const catalogState = useAionAgentCatalog(fixedAgent ? undefined : catalog);
  const [selectedAgentId, setSelectedAgentId] = useState<string>();
  const [profileIdentityId, setProfileIdentityId] = useState<string>();
  const [navigatorView, setNavigatorView] =
    useState<AionChatNavigatorView>(fixedAgent ? "conversations" : "agents");
  const selectedEntry = catalogState.entries.find(
    (entry) => entry.agent.id === selectedAgentId,
  );
  const agent = fixedAgent ?? selectedEntry?.agent;
  const conversations = useAionConversations({
    store,
    transport,
    onError,
    directory: conversationDirectory,
    agent,
    fixedContextId,
    selectedContextId: selectedAgentIdentityId === undefined || selectedEntry?.identityId === selectedAgentIdentityId
      ? selectedContextId : undefined,
    onContextUnavailable: () => onContextChange?.(undefined),
    createId,
    now,
  });
  const startedAgentRef = useRef<string | undefined>(undefined);
  const appliedIdentityIdRef = useRef<string | null | undefined>(undefined);
  const navigatorVisible =
    !fixedContextId &&
    !startNewConversation &&
    (showNavigator ?? true);
  const requestedEntry = useMemo(
    () => selectedAgentIdentityId
      ? preferredIdentityEntry(catalogState.entries, selectedAgentIdentityId)
      : undefined,
    [catalogState.entries, selectedAgentIdentityId],
  );
  // A restored agent URL should open on Threads before the catalog responds.
  const showThreads = selectedAgentIdentityId === undefined
    ? Boolean(fixedAgent) || navigatorView === "conversations"
    : Boolean(selectedAgentIdentityId && (catalogState.status === "loading" || requestedEntry));
  const openingRouteAgent = Boolean(selectedAgentIdentityId) && showThreads && !agent;

  useEffect(() => {
    if (
      selectedAgentIdentityId === undefined ||
      catalogState.status !== "ready"
    ) {
      return;
    }
    const entry = requestedEntry;
    if (
      appliedIdentityIdRef.current === selectedAgentIdentityId &&
      selectedAgentId === entry?.agent.id &&
      navigatorView === (entry ? "conversations" : "agents")
    ) {
      return;
    }

    appliedIdentityIdRef.current = selectedAgentIdentityId;
    conversations.clearSelection();
    setProfileIdentityId(undefined);
    setSelectedAgentId(entry?.agent.id);
    setNavigatorView(entry ? "conversations" : "agents");
    onAgentChange?.(entry?.agent, entry);
    if (selectedContextId === undefined) onContextChange?.(undefined);
  }, [
    requestedEntry,
    catalogState.status,
    conversations,
    navigatorView,
    onAgentChange,
    onContextChange,
    selectedContextId,
    selectedAgentId,
    selectedAgentIdentityId,
  ]);

  useEffect(() => {
    if (
      !startNewConversation ||
      !agent ||
      agent.availability !== "available" ||
      (conversations.status !== "ready" &&
        conversations.status !== "error") ||
      conversations.conversation ||
      startedAgentRef.current === agent.id
    ) {
      return;
    }
    startedAgentRef.current = agent.id;
    const contextId = conversations.createConversation();
    onContextChange?.(contextId);
  }, [
    agent,
    conversations,
    onContextChange,
    startNewConversation,
  ]);

  const selectAgent = (entry: AionAgentCatalogEntry) => {
    if (selectedAgentIdentityId !== undefined) {
      onAgentChange?.(entry.agent, entry);
      return;
    }
    conversations.clearSelection();
    setProfileIdentityId(undefined);
    setSelectedAgentId(entry.agent.id);
    setNavigatorView("conversations");
    onAgentChange?.(entry.agent, entry);
    onContextChange?.(undefined);
  };

  const returnToAgents = () => {
    if (selectedAgentIdentityId !== undefined) {
      onAgentChange?.(undefined);
      return;
    }
    conversations.clearSelection();
    setProfileIdentityId(undefined);
    setNavigatorView("agents");
    setSelectedAgentId(undefined);
    onAgentChange?.(undefined);
    onContextChange?.(undefined);
  };

  const createConversation = () => {
    const contextId = conversations.createConversation();
    if (contextId) {
      onContextChange?.(contextId);
    }
  };

  const selectConversation = (contextId: string) => {
    void conversations.selectConversation(contextId);
    onContextChange?.(contextId);
  };

  const updateConversation = (state: ChatConversationState) => {
    conversations.saveConversation(state);
    onConversationChange?.(state);
  };

  const handleBeforeSend: AionChatProviderProps["onBeforeSend"] = (context) => {
    const text = commandText(context.parts);
    const result = text
      ? onLocalCommand?.({
          text,
          agent: context.agent,
          conversation: context.conversation,
        })
      : undefined;
    if (!result) {
      return false;
    }
    if (result.type === "new-conversation") {
      createConversation();
    } else if (result.type === "message") {
      updateConversation(
        localMessage(
          context.conversation,
          result.text,
          modelId,
          currentTime,
        ),
      );
    }
    return true;
  };

  const confirmationPendingRef = useRef(false);
  const [removalConfirmation, setRemovalConfirmation] = useState<{
    readonly summary: AionConversationSummary;
    readonly store: AionConversationStore;
    readonly directory: AionConversationDirectory | undefined;
  }>();
  // A host-driven selection or authentication-scope change invalidates consent.
  const confirmation = removalConfirmation &&
    removalConfirmation.summary.agentId === agent?.id &&
    removalConfirmation.summary.contextId === conversations.selectedContextId &&
    removalConfirmation.store === store &&
    removalConfirmation.directory === conversationDirectory
    ? removalConfirmation : undefined;
  if (removalConfirmation && !confirmation) {
    setRemovalConfirmation(undefined);
  }

  const removeConversation = async (contextId: string) => {
    const summary = conversations.summaries.find(
      (candidate) => candidate.contextId === contextId,
    ) ?? (agent && contextId === conversations.selectedContextId ? {
      agentId: agent.id, contextId, title: "Conversation",
    } : undefined);
    if (!summary || !conversations.canRemoveConversation ||
      confirmationPendingRef.current || confirmation) {
      return;
    }
    if (!confirmRemoveConversation) {
      const metadata = conversationUpdates && selectConversationMetadata(
        conversationUpdates.store.getState(), summary.agentId, contextId,
      );
      const title = (metadata ? metadata.title : summary.generatedTitle) ??
        summary.title;
      setRemovalConfirmation({
        summary: { ...summary, title }, store, directory: conversationDirectory,
      });
      return;
    }
    confirmationPendingRef.current = true;
    try {
      const confirmed = await confirmRemoveConversation(summary);
      if (confirmed) await conversations.removeConversation(contextId);
    } finally {
      confirmationPendingRef.current = false;
    }
  };

  const viewAgentProfile =
    onViewAgentProfile ??
    (agentProfileSource
      ? (entry: AionAgentCatalogEntry) => {
          setProfileIdentityId(entry.identityId);
        }
      : undefined);

  return (
    <div
      className={["aion-chat__workspace", className]
        .filter(Boolean)
        .join(" ")}
      data-navigation={navigatorVisible || undefined}
      {...props}
    >
      <ConversationMetadataRefresh
        agentId={agent?.id}
        refresh={conversations.refreshMetadata}
      />
      {navigatorVisible ? (
        <AionChatNavigator
          view={showThreads ? "conversations" : "agents"}
          agents={catalogState.entries}
          conversations={conversations.summaries}
          selectedAgentId={agent?.id}
          selectedContextId={conversations.selectedContextId}
          pendingContextId={
            conversations.conversation?.activeRun?.status === "running"
              ? conversations.conversation.contextId
              : undefined
          }
          catalogLoading={catalogState.status === "loading"}
          catalogError={catalogState.error}
          conversationsLoading={openingRouteAgent || conversations.status === "loading"}
          hasMoreConversations={conversations.hasMoreConversations}
          conversationsError={conversations.error}
          showBack={!fixedAgent}
          newConversationDisabled={agent?.availability !== "available"}
          onSelectAgent={selectAgent}
          onBack={returnToAgents}
          onNewConversation={createConversation}
          onSelectConversation={selectConversation}
          onRetryCatalog={catalogState.reload}
          onRetryConversations={conversations.reload}
          onLoadMoreConversations={() => {
            void conversations.loadMoreConversations();
          }}
          timeZone={timeZone}
        />
      ) : null}
      <section
        className="aion-chat__workspace-chat"
        aria-label="Conversation"
      >
        {agent ? (
          <AionChatWorkspaceHeader
            agent={agent}
            catalogEntry={selectedEntry}
            canRemoveConversation={conversations.canRemoveConversation}
            onViewAgentProfile={viewAgentProfile}
            onRemoveConversation={() => {
              const contextId = conversations.selectedContextId;
              if (contextId) {
                void removeConversation(contextId);
              }
            }}
          />
        ) : null}
        {conversations.removalError ? (
          <div role="alert">
            <p>{conversations.removalError.message}</p>
            {conversations.canRemoveConversation ? (
              <button type="button" onClick={() => {
                const contextId = conversations.selectedContextId;
                if (contextId) void conversations.removeConversation(contextId);
              }}>
                Retry deletion
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="aion-chat__workspace-chat-content">
          {conversations.removalStatus ? (
            <p role="status">{conversations.removalStatus === "pending"
              ? "Deleting conversation…"
              : "Waiting for conversation deletion to complete."}</p>
          ) : agent && conversations.conversation ? (
            <AionChatProvider
              key={`${agent.id}:${conversations.conversation.contextId}`}
              transport={transport}
              attachmentUploader={attachmentUploader}
              agent={agent}
              conversation={conversations.conversation}
              onConversationChange={updateConversation}
              onRunStart={onRunStart}
              onRunEnd={onRunEnd}
              onError={onError}
              onBeforeSend={onLocalCommand ? handleBeforeSend : undefined}
              createId={createId}
              now={now}
            >
              <AionChatView
                {...chatViewProps}
                onLoadOlderTasks={conversationDirectory ? () => { void conversations.loadOlderTasks(); } : undefined}
                loadingOlderTasks={conversations.loadingOlderTasks}
                linkPreviewSource={
                  linkPreviewSource ?? chatViewProps?.linkPreviewSource
                }
              />
            </AionChatProvider>
          ) : openingRouteAgent ? null : (
            <div className="aion-chat__workspace-empty">
              <p>
                {agent
                  ? "Select or start a conversation."
                  : "Select an Aion to begin."}
              </p>
            </div>
          )}
        </div>
      </section>
      {confirmation ? (
        <AionChatDeleteConversationDialog
          summary={confirmation.summary}
          remote={Boolean(conversationDirectory)}
          onCancel={() => setRemovalConfirmation(undefined)}
          onConfirm={() => {
            setRemovalConfirmation(undefined);
            void conversations.removeConversation(confirmation.summary.contextId);
          }}
        />
      ) : null}
      {profileIdentityId && agentProfileSource ? (
        <Suspense fallback={null}>
          <AionAgentProfileDialog
            open
            identityId={profileIdentityId}
            source={agentProfileSource}
            appBaseUrl={agentProfileAppBaseUrl}
            onClose={() => setProfileIdentityId(undefined)}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
