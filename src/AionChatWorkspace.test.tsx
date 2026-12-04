import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AionChatWorkspace } from "./AionChatWorkspace";
import type { AionAgentCatalog } from "./catalog";
import {
  createInMemoryAionConversationStore,
} from "./conversations/memory-store";
import type { AionConversationDirectory } from "./conversations/directory";
import { AionConversationDirectoryError } from "./conversations/directory";
import { createAionConversationSnapshot } from "./conversations/snapshot";
import {
  type ChatAgent,
  type ChatConversationState,
  type ChatPart,
  createChatConversationState,
} from "./model";
import type { AionAgentProfileSource } from "./profile";
import { createBrowserAionConversationStore } from "./storage/browser";
import { FakeAionChatTransport } from "./testing/fake-transport";

const CATALOG: AionAgentCatalog = {
  list: () =>
    Promise.resolve([
      {
        agent: {
          id: "distribution-1",
          title: "Status agent",
          avatarImageUrl: "https://images.example/status.png",
          availability: "available",
        },
        identityId: "identity-1",
        distributionId: "distribution-1",
        organizationId: "organization-1",
        identityType: "Principal",
      },
    ]),
};

function createIds(): () => string {
  let value = 0;
  return () => `id-${++value}`;
}

function conversationWithMessage(
  contextId: string,
  agent: ChatAgent,
  text: string,
): ChatConversationState {
  return {
    ...createChatConversationState(contextId, agent),
    contextId,
    messages: [
      {
        id: `${contextId}-message`,
        role: "user",
        parts: [{ type: "text", text }],
        contextId,
        createdAt: "2026-09-03T12:00:00.000Z",
      },
    ],
    transcript: [{ type: "message", id: `${contextId}-message` }],
  };
}

afterEach(cleanup);

describe("AionChatWorkspace", () => {
  it.each(["list first", "thread first"])("retries the initial list without reopening the saved thread (%s)", async (order) => {
    const agent: ChatAgent = { id: "agent", title: "Chat agent", availability: "available" };
    const lastActivityAt = "2026-12-04T12:00:00Z";
    let failList!: (reason: Error) => void;
    const firstPage = new Promise<never>((_, reject) => { failList = reject; });
    let finishThread!: () => void;
    const thread = new Promise<void>((resolve) => { finishThread = resolve; });
    const list = vi.fn<AionConversationDirectory["list"]>().mockReturnValueOnce(firstPage)
      .mockResolvedValueOnce({ contexts: [{ contextId: "other", title: "Other thread", lastActivityAt }], nextOffset: 1 });
    const load = vi.fn<AionConversationDirectory["load"]>(async () => {
      await thread;
      return { conversation: conversationWithMessage("saved", agent, "Saved transcript"), title: "Saved thread", lastActivityAt };
    });
    const onContextChange = vi.fn();
    render(<AionChatWorkspace fixedAgent={agent} selectedContextId="saved" onContextChange={onContextChange}
      conversationDirectory={{ list, load }} transport={new FakeAionChatTransport(() => [])} />);
    await waitFor(() => { expect(list).toHaveBeenCalledOnce(); expect(load).toHaveBeenCalledOnce(); });

    const rejectList = async () => {
      failList(new AionConversationDirectoryError("directory_failed", "Could not load threads", true));
      await firstPage.catch(() => undefined);
    };
    const openThread = async () => { finishThread(); await thread; };
    await act(order === "list first" ? rejectList : openThread);
    await act(order === "list first" ? openThread : rejectList);

    const transcript = within(screen.getByRole("log")).getByText("Saved transcript");
    const retry = within(screen.getByRole("alert")).getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    await screen.findByRole("button", { name: /^Other thread/u });
    expect(within(screen.getByRole("log")).getByText("Saved transcript")).toBe(transcript);
    expect(screen.getByRole("button", { name: /^Saved thread/u }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(list.mock.calls.map(([, options]) => options?.offset)).toEqual([0, 0]);
    expect(load).toHaveBeenCalledOnce();
    expect(onContextChange).not.toHaveBeenCalled();
  });

  it.each(["page first", "thread first"])("keeps the selected thread and retries the failed sidebar page (%s)", async (order) => {
    const agent: ChatAgent = { id: "agent", title: "Chat agent", availability: "available" };
    const lastActivityAt = "2026-12-04T12:00:00Z";
    const row = (contextId: string) => ({ contextId, title: contextId, lastActivityAt });
    const history = (contextId: string) => ({
      conversation: conversationWithMessage(contextId, agent, `Transcript for ${contextId}`),
      title: contextId, lastActivityAt,
    });
    let rejectPage!: (error: Error) => void;
    const page = new Promise<never>((_, reject) => { rejectPage = reject; });
    let openThread!: (value: ReturnType<typeof history>) => void;
    const thread = new Promise<ReturnType<typeof history>>((resolve) => { openThread = resolve; });
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValueOnce({ contexts: [row("First"), row("Second")], nextOffset: 2 })
      .mockReturnValueOnce(page)
      .mockResolvedValueOnce({ contexts: [row("Third")] });
    const load = vi.fn<AionConversationDirectory["load"]>()
      .mockResolvedValueOnce(history("First")).mockReturnValueOnce(thread);
    const directory = { list, load };
    const transport = new FakeAionChatTransport(() => []);
    const change = vi.fn();
    function Host() {
      const [selected, setSelected] = useState<string | null>("First");
      return <AionChatWorkspace fixedAgent={agent} transport={transport} conversationDirectory={directory}
        selectedContextId={selected} onContextChange={(id) => { change(id); setSelected(id ?? null); }} />;
    }
    render(<Host />);
    await within(await screen.findByRole("log")).findByText("Transcript for First");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    fireEvent.click(screen.getByRole("button", { name: /^Second/u }));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    const deny = async () => {
      rejectPage(new AionConversationDirectoryError("access_denied", "Page denied", false));
      await page.catch(() => undefined);
    };
    const open = async () => {
      openThread(history("Second"));
      await thread;
    };
    await act(order === "page first" ? deny : open);
    await act(order === "page first" ? open : deny);

    expect(change.mock.calls).toEqual([["Second"]]);
    expect(load.mock.calls[1]?.[2]?.signal?.aborted).toBe(false);
    expect(within(screen.getByRole("log")).getByText("Transcript for Second")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Try again" }));
    await screen.findByRole("button", { name: /^Third/u });
    expect(list.mock.calls.map(([, options]) => options?.offset)).toEqual([0, 2, 2]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: /^Second/u }).getAttribute("aria-current")).toBe("true");
  });

  it.each<ChatPart>([
    { type: "file", file: { name: "report.pdf", url: "https://files.test/temporary-grant" } },
    { type: "text", text: "With custom input", metadata: { token: "temporary-grant" } },
    { type: "data", data: { value: 42, token: "temporary-grant" } },
  ])("keeps a failed draft visible when its original $type input must be supplied again", async (part) => {
    const agent: ChatAgent = { id: "agent", title: "Chat agent", availability: "available" };
    const contextId = "local";
    const now = "2026-12-04T12:00:00Z";
    const snapshot = createAionConversationSnapshot({
      ...createChatConversationState(contextId, agent), contextId,
      messages: [{ id: "message", role: "user", parts: [part], createdAt: now, contextId }],
      transcript: [{ type: "message", id: "message" }],
      turns: [{ id: "turn", userMessageId: "message", requestIds: ["request"], status: "failed",
        createdAt: now, updatedAt: now, assistantMessageIds: [], taskIds: [], artifactIds: [],
        error: { code: "offline", message: "Offline.", retryable: true } }],
    }, { localDraft: true });
    expect(JSON.stringify(snapshot)).not.toContain("temporary-grant");
    const transport = new FakeAionChatTransport(() => []);
    render(<AionChatWorkspace fixedAgent={agent} fixedContextId={contextId} transport={transport}
      conversationStore={createInMemoryAionConversationStore([snapshot])}
      conversationDirectory={{
        list: () => Promise.resolve({ contexts: [] }),
        load: () => Promise.reject(new AionConversationDirectoryError("context_not_found", "Missing", false)),
      }} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Send a new message with the original");
    expect(screen.getByRole("log")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(transport.requests).toEqual([]);
  });

  it("reopens a failed first send and retries the original message only when asked", async () => {
    const agent: ChatAgent = { id: "agent", title: "Chat agent", availability: "available" };
    const openStore = () => createBrowserAionConversationStore({ scopeKey: "failed-first-send" });
    const store = openStore();
    const load = vi.fn<AionConversationDirectory["load"]>().mockRejectedValue(
      new AionConversationDirectoryError("context_not_found", "Missing thread", false),
    );
    const directory: AionConversationDirectory = { list: () => Promise.resolve({ contexts: [] }), load };
    const transport = new FakeAionChatTransport((request) => {
      if (request.attempt === 1) throw new Error("Connection lost");
      return [{ event: {
        type: "task.status-changed", eventId: "ack", occurredAt: request.message.createdAt,
        requestId: request.requestId, turnId: request.turnId, contextId: request.contextId!,
        taskId: "task", state: "completed", final: true,
      } }];
    });
    const onContextChange = vi.fn();
    const props = { fixedAgent: agent, transport, conversationDirectory: directory, onContextChange };
    const first = render(<AionChatWorkspace {...props} conversationStore={store} />);
    fireEvent.click(await screen.findByRole("button", { name: "New thread" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Chat message" }), {
      target: { value: "Please keep this message" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("Connection lost");
    const [original] = transport.requests;
    if (!original?.contextId) throw new Error("Expected a send with a context ID");
    const contextId = original.contextId;
    await waitFor(async () => {
      expect((await store.load(agent.id, contextId))?.conversation.turns[0]?.status).toBe("failed");
    });
    first.unmount();
    onContextChange.mockClear();

    const restored = render(<AionChatWorkspace {...props} conversationStore={openStore()} selectedContextId={contextId} />);
    await waitFor(() => expect(load).toHaveBeenCalledWith(agent, contextId, expect.anything()));
    expect(await within(await screen.findByRole("log")).findByText("Please keep this message")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Connection lost");
    expect(onContextChange).not.toHaveBeenCalled();
    expect(transport.requests).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(async () => {
      expect((await store.load(agent.id, contextId))?.conversation.tasks.task?.status.state).toBe("completed");
    });
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]).toMatchObject({
      contextId, message: original.message, turnId: original.turnId, attempt: 2,
    });
    expect(transport.requests[1]?.requestId).not.toBe(original.requestId);
    expect((await store.load(agent.id, contextId))?.localDraft).toBeUndefined();

    restored.unmount();
    render(<AionChatWorkspace {...props} conversationStore={openStore()} selectedContextId={contextId} />);
    await waitFor(() => expect(onContextChange).toHaveBeenCalledWith(undefined));
    expect(screen.queryByRole("log")).toBeNull();
    expect(transport.requests).toHaveLength(2);
  });

  it.each([false, true])("blocks chat during deletion and keeps an in-progress retry available with live updates=%s", async (withUpdates) => {
    const agent: ChatAgent = {
      id: "distribution-1", title: "Status agent", availability: "available",
    };
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const remove = vi.fn<NonNullable<AionConversationDirectory["delete"]>>()
      .mockRejectedValueOnce(new AionConversationDirectoryError(
        "deletion_in_progress", "Deletion is still in progress.", true,
      ))
      .mockReturnValueOnce(pending);
    const directory: AionConversationDirectory = {
      list: () => Promise.resolve({ contexts: [] }),
      load: () => Promise.resolve({
        conversation: conversationWithMessage("context-1", agent, "History"),
        lastActivityAt: "2026-09-03T12:00:00Z",
      }),
      delete: remove,
    };
    const transport = new FakeAionChatTransport(() => []);
    render(<AionChatWorkspace
      fixedAgent={agent}
      fixedContextId="context-1"
      conversationDirectory={directory}
      conversationUpdatesSource={withUpdates ? {
        scopeKey: "user:organization",
        async *subscribe() {
          yield await Promise.resolve({ reset: false, updates: [] });
        },
      } : undefined}
      transport={transport}
      confirmRemoveConversation={() => true}
    />);
    await screen.findByRole("textbox", { name: "Chat message" });
    fireEvent.click(screen.getByLabelText("Conversation options"));
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent", expect.stringContaining("Deletion is still in progress"),
    );
    expect(screen.queryByRole("textbox", { name: "Chat message" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry deletion" }));
    expect(await screen.findByRole("status")).toHaveProperty(
      "textContent", "Deleting conversation…",
    );
    fireEvent.click(screen.getByLabelText("Conversation options"));
    expect(screen.getByRole("button", { name: "Delete chat" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    expect(remove).toHaveBeenCalledTimes(2);
    finish();
    await screen.findByText("Select or start a conversation.");
    expect(transport.requests).toEqual([]);
  });

  it("exposes selected-Aion header actions to the host", async () => {
    const onViewAgentProfile = vi.fn();
    const view = render(
      <AionChatWorkspace
        catalog={CATALOG}
        transport={new FakeAionChatTransport(() => [])}
        onViewAgentProfile={onViewAgentProfile}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /Status agent/u }),
    );

    expect(screen.getByRole("heading", { name: "Status agent" }))
      .toBeTruthy();
    const avatar = view.container.querySelector(
      ".aion-chat__agent-avatar.aion-chat__workspace-avatar",
    );
    expect(avatar?.querySelector("img")?.getAttribute("src"))
      .toBe("https://images.example/status.png");
    expect(view.container.querySelector(".aion-chat__message-avatar"))
      .toBeNull();
    expect(screen.getByRole("button", { name: "Start audio call" }))
      .toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Email Aion" }))
      .toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("Conversation options"));
    const deleteChat = screen.getByRole("button", { name: "Delete chat" });
    expect(
      deleteChat.classList.contains("aion-chat__workspace-menu-danger"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "View profile" }));

    expect(onViewAgentProfile).toHaveBeenCalledWith(
      expect.objectContaining({ identityId: "identity-1" }),
    );
  });

  it("loads the built-in identity profile only after it is opened", async () => {
    const load = vi.fn<AionAgentProfileSource["load"]>(() =>
      Promise.resolve({
        identity: {
          id: "identity-1",
          agentType: "Principal" as const,
          organizationId: "organization-1",
          name: "Status agent",
          biography: "Summarizes project status.",
        },
        channels: [
          {
            distributionId: "distribution-1",
            networkType: "Slack" as const,
            projectId: "project-1",
            projectName: "Status",
          },
        ],
      }),
    );
    const source: AionAgentProfileSource = { load };
    render(
      <AionChatWorkspace
        catalog={CATALOG}
        transport={new FakeAionChatTransport(() => [])}
        agentProfileSource={source}
      />,
    );

    expect(load).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: /Status agent/u }),
    );
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Conversation options"));
    fireEvent.click(screen.getByRole("button", { name: "View profile" }));

    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(load.mock.calls[0]?.[0]).toBe("identity-1");
    expect(load.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    const dialog = await screen.findByRole("dialog", {
      name: "Aion Profile",
    });
    expect(within(dialog).getByText("Summarizes project status."))
      .toBeTruthy();
    expect(within(dialog).getByText("Slack")).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close Aion profile" }),
    );
    await waitFor(() => expect(document.body.contains(dialog)).toBe(false));
  });

  it("selects the available distribution for a controlled identity", async () => {
    const unavailableEntry = {
      agent: {
        id: "distribution-unavailable",
        title: "Unavailable status agent",
        availability: "unavailable" as const,
      },
      identityId: "identity-1",
      distributionId: "distribution-unavailable",
      organizationId: "organization-1",
      identityType: "Principal" as const,
    };
    const availableEntry = {
      ...unavailableEntry,
      agent: {
        id: "distribution-available",
        title: "Available status agent",
        availability: "available" as const,
      },
      distributionId: "distribution-available",
    };
    const list = vi.fn(() => Promise.resolve({ contexts: [] }));
    const directory: AionConversationDirectory = {
      list,
      load: () => Promise.reject(new Error("Not listed")),
    };
    const transport = new FakeAionChatTransport(() => []);
    const onAgentChange = vi.fn();

    render(
      <AionChatWorkspace
        catalog={{
          list: () => Promise.resolve([
            unavailableEntry,
            availableEntry,
          ]),
        }}
        conversationDirectory={directory}
        selectedAgentIdentityId="identity-1"
        transport={transport}
        onAgentChange={onAgentChange}
      />,
    );

    expect(await screen.findByRole("heading", {
      name: "Available status agent",
    })).toBeTruthy();
    expect(list).toHaveBeenCalledWith(
      availableEntry.agent,
      expect.any(Object),
    );
    expect(onAgentChange).toHaveBeenCalledWith(
      availableEntry.agent,
      availableEntry,
    );
    expect(transport.requests).toEqual([]);
  });

  it("opens Threads immediately and restores the host's selection outside the first directory page", async () => {
    let finishCatalog!: () => void;
    const catalogReady = new Promise<void>((resolve) => { finishCatalog = resolve; });
    const catalog: AionAgentCatalog = {
      list: async (options) => {
        await catalogReady;
        return CATALOG.list(options);
      },
    };
    const load = vi.fn<AionConversationDirectory["load"]>((agent, contextId) =>
      Promise.resolve({
        conversation: conversationWithMessage(contextId, agent, "Saved conversation"),
        lastActivityAt: "2026-09-03T12:00:00.000Z",
        title: "Saved thread",
      }),
    );
    const directory: AionConversationDirectory = {
      list: () => Promise.resolve({ contexts: [] }),
      load,
    };
    const onContextChange = vi.fn();
    render(
      <AionChatWorkspace
        catalog={catalog}
        conversationDirectory={directory}
        selectedAgentIdentityId="identity-1"
        selectedContextId="saved"
        transport={new FakeAionChatTransport(() => [])}
        onContextChange={onContextChange}
      />,
    );

    const navigator = within(screen.getByRole("navigation", { name: "Chat navigation" }));
    expect(navigator.getByRole("heading", { name: "Threads" })).toBeTruthy();
    expect(navigator.getByRole("status").textContent).toContain("Loading conversations");
    finishCatalog();
    const transcript = await screen.findByRole("log");
    expect(within(transcript).getByText("Saved conversation")).toBeTruthy();
    expect(navigator.getByRole("button", { name: /^Saved thread/u }).getAttribute("aria-current")).toBe("true");
    expect(load).toHaveBeenCalledTimes(1);
    expect(onContextChange).not.toHaveBeenCalled();
  });

  it("keeps catalog order when a controlled identity is unavailable", async () => {
    const firstAgent: ChatAgent = {
      id: "distribution-first",
      title: "First unavailable agent",
      availability: "unavailable",
    };
    const secondAgent: ChatAgent = {
      ...firstAgent,
      id: "distribution-second",
      title: "Second unavailable agent",
    };

    render(
      <AionChatWorkspace
        catalog={{
          list: () => Promise.resolve([
            {
              agent: firstAgent,
              identityId: "identity-1",
              distributionId: firstAgent.id,
              organizationId: "organization-1",
              identityType: "Principal",
            },
            {
              agent: secondAgent,
              identityId: "identity-1",
              distributionId: secondAgent.id,
              organizationId: "organization-1",
              identityType: "Principal",
            },
          ]),
        }}
        selectedAgentIdentityId="identity-1"
        transport={new FakeAionChatTransport(() => [])}
      />,
    );

    expect(await screen.findByRole("heading", {
      name: "First unavailable agent",
    })).toBeTruthy();
  });

  it("reports controlled selection and return requests to the host", async () => {
    const onAgentChange = vi.fn();
    const view = render(
      <AionChatWorkspace
        catalog={CATALOG}
        selectedAgentIdentityId={null}
        transport={new FakeAionChatTransport(() => [])}
        onAgentChange={onAgentChange}
      />,
    );

    const agentButton = await screen.findByRole("button", {
      name: /Status agent/u,
    });
    fireEvent.click(agentButton);
    expect(onAgentChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "distribution-1" }),
      expect.objectContaining({ identityId: "identity-1" }),
    );
    expect(screen.queryByRole("heading", { name: "Status agent" }))
      .toBeNull();

    view.rerender(
      <AionChatWorkspace
        catalog={CATALOG}
        selectedAgentIdentityId="identity-1"
        transport={new FakeAionChatTransport(() => [])}
        onAgentChange={onAgentChange}
      />,
    );
    expect(await screen.findByRole("heading", { name: "Status agent" }))
      .toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to Aions" }));
    expect(onAgentChange).toHaveBeenLastCalledWith(undefined);

    view.rerender(
      <AionChatWorkspace
        catalog={CATALOG}
        selectedAgentIdentityId="missing-identity"
        transport={new FakeAionChatTransport(() => [])}
        onAgentChange={onAgentChange}
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Aions" })).toBeTruthy();
      expect(onAgentChange).toHaveBeenLastCalledWith(undefined, undefined);
    });
  });

  it("selects an agent, creates a context, and persists the chat", async () => {
    const store = createInMemoryAionConversationStore();
    const transport = new FakeAionChatTransport(() => []);
    render(
      <AionChatWorkspace
        catalog={CATALOG}
        conversationStore={store}
        transport={transport}
        createId={createIds()}
        now={() => "2026-09-03T12:00:00.000Z"}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /Status agent/u }),
    );
    fireEvent.click(screen.getByRole("button", { name: "New thread" }));
    const composer = screen.getByRole("textbox", { name: "Chat message" });
    fireEvent.change(composer, { target: { value: "What changed?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(transport.requests).toHaveLength(1));
    expect(transport.requests[0]).toMatchObject({
      contextId: "id-1",
      agent: { id: "distribution-1" },
      message: {
        parts: [{ type: "text", text: "What changed?" }],
      },
    });
    await waitFor(async () => {
      const saved = await store.load("distribution-1", "id-1");
      expect(saved?.title).toBe("What changed?");
    });
  });

  it("supports a fixed agent and context without navigation", async () => {
    render(
      <AionChatWorkspace
        fixedAgent={{
          id: "distribution-1",
          title: "Status agent",
          availability: "available",
        }}
        fixedContextId="context-fixed"
        transport={new FakeAionChatTransport(() => [])}
      />,
    );

    expect(screen.queryByRole("navigation")).toBeNull();
    expect(
      await screen.findByRole("textbox", { name: "Chat message" }),
    ).toBeTruthy();
  });

  it("starts a new chat when remote history is unavailable", async () => {
    const directory: AionConversationDirectory = {
      list: () => Promise.reject(new Error("Unavailable")),
      load: () => Promise.reject(new Error("Unavailable")),
    };
    render(
      <AionChatWorkspace
        fixedAgent={{
          id: "distribution-1",
          title: "Status agent",
          availability: "available",
        }}
        conversationDirectory={directory}
        startNewConversation
        transport={new FakeAionChatTransport(() => [])}
        createId={() => "context-new"}
      />,
    );

    expect(
      await screen.findByRole("textbox", { name: "Chat message" }),
    ).toBeTruthy();
  });

  it("disables new conversations for a fixed unavailable agent", async () => {
    render(
      <AionChatWorkspace
        fixedAgent={{
          id: "distribution-1",
          title: "Status agent",
          availability: "unavailable",
        }}
        transport={new FakeAionChatTransport(() => [])}
      />,
    );

    expect(await screen.findByRole("button", { name: "New thread" }))
      .toHaveProperty("disabled", true);
  });

  it("loads unavailable-agent history without invoking transport", async () => {
    const unavailableReason =
      "This Aion Chat distribution is not active.";
    const agent: ChatAgent = {
      id: "distribution-1",
      title: "Status agent",
      availability: "unavailable",
      unavailableReason,
    };
    const cachedConversation = conversationWithMessage(
      "context-cached",
      agent,
      "Cached history",
    );
    const remoteConversation = conversationWithMessage(
      "context-remote",
      agent,
      "Remote history",
    );
    const store = createInMemoryAionConversationStore([
      createAionConversationSnapshot(cachedConversation, {
        updatedAt: "2026-09-03T12:00:00.000Z",
      }),
    ]);
    const list = vi.fn(() =>
      Promise.resolve({
        contexts: [
          {
            contextId: "context-cached",
            lastActivityAt: "2026-09-03T13:00:00.000Z",
          },
          {
            contextId: "context-remote",
            lastActivityAt: "2026-09-03T12:00:00.000Z",
          },
        ],
      }),
    );
    const load = vi.fn(() =>
      Promise.resolve({
        conversation: remoteConversation,
        lastActivityAt: "2026-09-03T12:00:00.000Z",
      }),
    );
    const directory: AionConversationDirectory = { list, load };
    const catalog: AionAgentCatalog = {
      list: () =>
        Promise.resolve([
          {
            agent,
            identityId: "identity-1",
            distributionId: "distribution-1",
            organizationId: "organization-1",
            identityType: "Principal",
          },
        ]),
    };
    const transport = new FakeAionChatTransport(() => []);
    const uploader = {
      upload: vi.fn(() =>
        Promise.resolve({ url: "https://example.com/image.png" }),
      ),
    };
    const onLocalCommand = vi.fn();

    render(
      <AionChatWorkspace
        catalog={catalog}
        conversationStore={store}
        conversationDirectory={directory}
        transport={transport}
        attachmentUploader={uploader}
        onLocalCommand={onLocalCommand}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /Status agent/u }),
    );

    expect(await screen.findAllByText("Cached history")).toHaveLength(1);
    expect(screen.getByText("Conversation")).toBeTruthy();
    expect(list).toHaveBeenCalledWith(agent, expect.any(Object));
    expect(load).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", {
        name: /Conversation/u,
      }),
    );

    const transcript = await screen.findByRole("log");
    expect(await within(transcript).findByText("Remote history")).toBeTruthy();
    expect(load).toHaveBeenCalledWith(
      agent,
      "context-remote",
      expect.any(Object),
    );

    const composer = screen.getByRole("textbox", { name: "Chat message" });
    expect(composer).toHaveProperty("readOnly", true);
    expect(screen.getAllByText(unavailableReason)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "New thread" }))
      .toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Attach files" }))
      .toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Send" }))
      .toHaveProperty("disabled", true);

    fireEvent.change(composer, { target: { value: "/help" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(onLocalCommand).not.toHaveBeenCalled();
    expect(uploader.upload).not.toHaveBeenCalled();
    expect(transport.requests).toEqual([]);
  });

  it("confirms before removing local conversation history", async () => {
    const agent = {
      id: "distribution-1",
      title: "Status agent",
      availability: "available" as const,
    };
    const snapshot = createAionConversationSnapshot(
      {
        id: "context-1",
        agent,
        contextId: "context-1",
        turns: [],
        messages: [],
        transcript: [],
        tasks: {},
        artifacts: {},
        seenEventIds: {},
      },
      { updatedAt: "2026-09-03T12:00:00.000Z" },
    );
    const store = createInMemoryAionConversationStore([snapshot]);
    const confirmRemove = vi.fn().mockResolvedValue(false);
    render(
      <AionChatWorkspace
        fixedAgent={agent}
        conversationStore={store}
        transport={new FakeAionChatTransport(() => [])}
        confirmRemoveConversation={confirmRemove}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /^New conversation/u }),
    );
    fireEvent.click(
      await screen.findByLabelText("Conversation options"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));

    await waitFor(() => expect(confirmRemove).toHaveBeenCalledTimes(1));
    expect(await store.load("distribution-1", "context-1")).not.toBeNull();
  });

  it("does not offer local-only deletion for a read-only remote directory", async () => {
    const confirmRemove = vi.fn().mockResolvedValue(true);
    const directory: AionConversationDirectory = {
      list: () => Promise.resolve({ contexts: [] }),
      load: () => Promise.reject(new Error("Not listed")),
    };
    render(
      <AionChatWorkspace
        fixedAgent={{
          id: "distribution-1",
          title: "Status agent",
          availability: "available",
        }}
        conversationDirectory={directory}
        transport={new FakeAionChatTransport(() => [])}
        confirmRemoveConversation={confirmRemove}
        createId={() => "context-new"}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "New thread" }),
    );
    fireEvent.click(
      await screen.findByLabelText("Conversation options"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete chat" }));

    expect(screen.getByRole("button", { name: "Delete chat" }).hasAttribute("disabled")).toBe(true);
    expect(confirmRemove).not.toHaveBeenCalled();
    expect(screen.queryByText("New conversation")).not.toBeNull();
  });

  it("handles host commands without sending them to the agent", async () => {
    const transport = new FakeAionChatTransport(() => []);
    const onLocalCommand = vi.fn(({ text }: { text: string }) =>
      text === "/clear"
        ? { type: "new-conversation" as const }
        : { type: "message" as const, text: "Local help" },
    );
    render(
      <AionChatWorkspace
        catalog={CATALOG}
        transport={transport}
        onLocalCommand={onLocalCommand}
        createId={createIds()}
      />,
    );

    fireEvent.click(
      await screen.findByRole("button", { name: /Status agent/u }),
    );
    fireEvent.click(screen.getByRole("button", { name: "New thread" }));
    const composer = screen.getByRole("textbox", { name: "Chat message" });
    fireEvent.change(composer, { target: { value: "/help" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await within(screen.getByRole("log")).findByText("Local help"))
      .toBeTruthy();
    expect(transport.requests).toEqual([]);

    fireEvent.change(composer, { target: { value: "/clear" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(onLocalCommand).toHaveBeenCalledTimes(2));
    expect(transport.requests).toEqual([]);
    expect(within(screen.getByRole("log")).queryByText("Local help"))
      .toBeNull();
  });
});
