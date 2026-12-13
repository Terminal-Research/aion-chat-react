import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import {
  AionChatTheme,
  AionChatWorkspace,
  AionConversationDirectoryError,
  type AionAgentCatalog,
  type AionAgentProfileSource,
  type AionLinkPreviewSource,
  type AionConversationDirectory,
  type AionConversationUpdate,
  type AionConversationUpdates,
  type AionConversationUpdatesSource,
  type ChatAgent,
  type ChatConversationState,
  type ChatMessage,
} from "../../../src/index";
import { createBrowserAionConversationStore } from "../../../src/storage/browser";
import { FakeAionChatTransport } from "../../../src/testing";
import "../../../src/styles/aion-chat.css";
import "./fixture.css";
import { replyTransport } from "./reply-transport";
import { restoredThread, transcriptTransport } from "./transcript";

const fixtureOptions = new URLSearchParams(location.search);
const restoreDraft = fixtureOptions.has("restore-draft");

const AVAILABLE_AGENT: ChatAgent = {
  id: "available-agent",
  title: "Available agent",
  availability: "available",
};
const UNAVAILABLE_AGENT: ChatAgent = {
  id: "unavailable-agent",
  title: "Unavailable agent",
  availability: "unavailable",
  unavailableReason: "This fixture agent is paused.",
};
const AVAILABLE_CONTEXT_IDS = Array.from(
  { length: 40 },
  (_, index) => `available-context-${String(index + 1).padStart(2, "0")}`,
);
const UNAVAILABLE_CONTEXT_IDS = ["unavailable-context"];
const generatedTitles = new Map<string, string | null>();
const deletedContexts = new Set<string>();
const liveTasks = new Map<string, AionConversationUpdate>();

// Test-only server state survives subscription reconnects, not page reloads.
window.addEventListener("conversation-updates", (event) => {
  const frame = (event as CustomEvent<AionConversationUpdates>).detail;
  for (const update of frame.updates) {
    if (update.kind === "ConversationSummaryUpdated") generatedTitles.set(update.contextId, update.title);
    else liveTasks.set(update.taskId, update);
  }
});

const updatesSource: AionConversationUpdatesSource = {
  scopeKey: "browser-fixture",
  async *subscribe({ signal }) {
    const queue: AionConversationUpdates[] = [];
    let wake = () => {};
    const receive = (event: Event) => {
      queue.push((event as CustomEvent<AionConversationUpdates>).detail);
      wake();
    };
    const abort = () => wake();
    window.addEventListener("conversation-updates", receive);
    signal.addEventListener("abort", abort);
    try {
      yield { reset: true, updates: [...liveTasks.values()].filter((update) =>
        update.kind === "TaskStatusUpdated" && !/COMPLETED|FAILED|REJECTED|CANCELLED/u.test(update.taskState)) };
      while (!signal.aborted) {
        const frame = queue.shift();
        if (frame) yield frame;
        else await new Promise<void>((resolve) => { wake = resolve; });
      }
    } finally {
      window.removeEventListener("conversation-updates", receive);
      signal.removeEventListener("abort", abort);
    }
  },
};

const catalog: AionAgentCatalog = {
  list: () =>
    Promise.resolve(
      [AVAILABLE_AGENT, UNAVAILABLE_AGENT].map((agent) => ({
        agent,
        identityId: `${agent.id}-identity`,
        distributionId: `${agent.id}-distribution`,
        organizationId: "browser-fixture",
        identityType: "Principal" as const,
      })),
    ),
};

function contextIdsFor(agent: ChatAgent): readonly string[] {
  return agent.id === AVAILABLE_AGENT.id
    ? AVAILABLE_CONTEXT_IDS
    : UNAVAILABLE_CONTEXT_IDS;
}

function activityAt(index: number): string {
  return new Date(Date.UTC(2026, 8, 3, 12, 0, -index)).toISOString();
}

function conversation(
  agent: ChatAgent,
  contextId: string,
): ChatConversationState {
  const messageCount = contextId === AVAILABLE_CONTEXT_IDS[0] ? 64 : 2;
  const messages: ChatMessage[] = Array.from(
    { length: messageCount },
    (_, index) => ({
      id: `${contextId}-message-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      parts: fixtureOptions.has("link-previews") && index === messageCount - 1 ? [
        { type: "text", text: "Resources: [Article](https://example.com/article), " +
          "[Video](https://www.youtube.com/watch?v=dQw4w9WgXcQ), " +
          "[Post](https://x.com/user/status/12345). " +
          "[Same article](https://example.com/article#section) and " +
          "[Unavailable](https://example.com/missing)." },
      ] : fixtureOptions.has("image-parts") && index === messageCount - 1 ? [
        { type: "text", text: "Before the image." },
        {
          type: "file",
          file: fixtureOptions.has("embedded-image") ? {
            name: "diagram.png",
            mediaType: "image/png",
            bytes: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          } : {
            name: "Landscape.svg",
            mediaType: "image/svg+xml",
            url: "/tests/browser/fixture/image.svg",
          },
        },
        { type: "text", text: "After the image." },
      ] : [
        {
          type: "text",
          text:
            index === 0
              ? `${contextId} prompt`
              : `Historical response ${index} for ${contextId}.` +
                (fixtureOptions.has("long-history")
                  ? "\n\n" + "A longer restored message with variable height. ".repeat((index % 8 + 1) * 12)
                  : ""),
        },
      ],
      contextId,
      createdAt: new Date(Date.UTC(2026, 8, 1, 12, index)).toISOString(),
    }),
  );
  return {
    id: contextId,
    agent,
    contextId,
    turns: [],
    messages,
    transcript: messages.map((message) => ({
      type: "message" as const,
      id: message.id,
    })),
    tasks: {},
    artifacts: {},
    seenEventIds: {},
  };
}

const directory: AionConversationDirectory = {
  list: (agent, options = {}) => {
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 50;
    const contextIds = contextIdsFor(agent).filter(
      (contextId) => !deletedContexts.has(contextId),
    );
    const page = contextIds.slice(offset, offset + limit);
    return Promise.resolve({
      contexts: page.map((contextId, index) => ({
        contextId,
        lastActivityAt: activityAt(offset + index),
        title: generatedTitles.get(contextId) ?? null,
      })),
      nextOffset: offset + page.length < contextIds.length
        ? offset + page.length
        : undefined,
    });
  },
  load: async (agent, contextId, options) => {
    if (fixtureOptions.has("transcript")) return restoredThread(agent, contextId, options?.pageToken);
    if (fixtureOptions.has("deferred-history")) {
      await new Promise<void>((resolve) => {
        window.addEventListener("load-history", () => resolve(), { once: true });
      });
    }
    const index = contextIdsFor(agent).indexOf(contextId);
    if (restoreDraft && index < 0) throw new AionConversationDirectoryError("context_not_found", "Missing thread", false);
    return Promise.resolve({
      conversation: conversation(agent, contextId),
      lastActivityAt: activityAt(Math.max(index, 0)),
      title: generatedTitles.get(contextId) ?? null,
    });
  },
  delete: (_agent, contextId) => {
    deletedContexts.add(contextId);
    return Promise.resolve();
  },
};

const profileSource: AionAgentProfileSource = {
  load: (identityId) =>
    Promise.resolve({
      identity: {
        id: identityId,
        agentType: "Principal",
        organizationId: "browser-fixture",
        name: "Available agent",
        atName: "available-agent",
        biography: "A browser fixture agent.",
        email: "available@example.test",
        website: "https://example.test/available-agent",
      },
      channels: [
        {
          distributionId: "available-agent-distribution",
          networkType: "AionChat",
          projectId: "browser-fixture-project",
          projectName: "Browser fixture",
          agentEnvironmentName: "Production",
        },
      ],
    }),
};

const previewSource: AionLinkPreviewSource = {
  loadMany: async (urls) => (await Promise.all(urls.map((url) => previewSource.load(url))))
    .filter((preview) => preview !== undefined),
  load: (url) => Promise.resolve(url.endsWith("missing") ? undefined : {
    url,
    title: url.includes("youtube.com") ? "Video preview" : url.includes("x.com/")
      ? "Post preview" : "Article preview",
    siteName: new URL(url).hostname,
    description: "A compact card below the completed response.",
    imageUrl: `${location.origin}/tests/browser/fixture/image.svg`,
    embed: url.includes("youtube.com") ? { kind: "YouTube", value: "dQw4w9WgXcQ" }
      : url.includes("x.com/") ? { kind: "X", value: "12345" } : undefined,
  }),
};

// Keep local waiting observable until the browser test delivers the response.
const transport = new FakeAionChatTransport((request) => new Promise((resolve) => {
  window.addEventListener("complete-chat-request", () => resolve([{ event: {
    type: "run.completed",
    eventId: `${request.requestId}-completed`,
    requestId: request.requestId,
    occurredAt: new Date().toISOString(),
  } }]), { once: true });
}));
const store = createBrowserAionConversationStore({
  scopeKey: "browser-fixture",
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="browser-fixture">
      <AionChatTheme className="browser-fixture__theme">
        <AionChatWorkspace
          catalog={catalog}
          fixedAgent={restoreDraft ? AVAILABLE_AGENT : undefined}
          selectedContextId={restoreDraft ? fixtureOptions.get("thread") : undefined}
          onContextChange={restoreDraft ? (id) => {
            const url = new URL(location.href);
            if (id) url.searchParams.set("thread", id);
            else url.searchParams.delete("thread");
            history.replaceState(null, "", url);
          } : undefined}
          agentProfileSource={profileSource}
          linkPreviewSource={fixtureOptions.has("link-previews") ? previewSource : undefined}
          conversationDirectory={directory}
          conversationUpdatesSource={new URLSearchParams(location.search).has("updates") ? updatesSource : undefined}
          conversationStore={store}
          transport={fixtureOptions.has("transcript") ? transcriptTransport :
            fixtureOptions.has("reply-space") ? replyTransport : transport}
          attachmentUploader={{
            upload: (file) =>
              Promise.resolve({
                url: `https://example.test/${encodeURIComponent(file.name)}`,
              }),
          }}
        />
      </AionChatTheme>
    </main>
  </StrictMode>,
);
