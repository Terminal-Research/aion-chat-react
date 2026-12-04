import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  type ChatAgent,
  type ChatConversationState,
  createChatConversationState,
} from "../model";
import type {
  AionConversationDirectory,
  AionConversationDirectoryListOptions,
  AionConversationDirectoryLoadOptions,
  AionConversationDirectoryPage,
} from "./directory";
import { createInMemoryAionConversationStore } from "./memory-store";
import { AionConversationDirectoryError } from "./directory-error";
import { createAionConversationSnapshot } from "./snapshot";
import { useAionConversations } from "./useAionConversations";

const FIRST_AGENT: ChatAgent = {
  id: "distribution-1",
  title: "Status agent",
  availability: "available",
};

const SECOND_AGENT: ChatAgent = {
  ...FIRST_AGENT,
  id: "distribution-2",
  title: "Writing agent",
};

const UNAVAILABLE_AGENT: ChatAgent = {
  ...FIRST_AGENT,
  availability: "unavailable",
};

function withMessage(
  conversation: ChatConversationState,
): ChatConversationState {
  return {
    ...conversation,
    messages: [
      {
        id: "message-1",
        role: "user",
        parts: [{ type: "text", text: "Daily status" }],
        contextId: conversation.contextId,
        createdAt: "2026-09-03T12:00:00.000Z",
      },
    ],
    transcript: [{ type: "message", id: "message-1" }],
  };
}

function remoteConversation(contextId: string): ChatConversationState {
  return withMessage({
    ...createChatConversationState(contextId, FIRST_AGENT),
    contextId,
  });
}

function remoteContext(contextId: string, lastActivityAt: string) {
  return { contextId, lastActivityAt };
}

function remoteResult(
  contextId: string,
  lastActivityAt = "2026-09-03T14:00:00.000Z",
) {
  return {
    conversation: remoteConversation(contextId),
    lastActivityAt,
  };
}

function deferredPage() {
  let resolve!: (page: AionConversationDirectoryPage) => void;
  const promise = new Promise<AionConversationDirectoryPage>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("useAionConversations", () => {
  it("persists context confirmation during a send before the stream finishes", async () => {
    const store = createInMemoryAionConversationStore();
    const hook = renderHook(() => useAionConversations({ store, agent: FIRST_AGENT, createId: () => "draft" }));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    act(() => { hook.result.current.createConversation(); });
    const now = "2026-09-03T12:00:00Z";
    const running: ChatConversationState = {
      ...remoteConversation("draft"),
      activeRun: { requestId: "request", turnId: "turn", attempt: 1, status: "running", startedAt: now },
    };
    act(() => hook.result.current.saveConversation(running));
    await waitFor(async () => expect((await store.load(FIRST_AGENT.id, "draft"))?.localDraft).toBe(true));
    act(() => hook.result.current.saveConversation({
      ...running, tasks: { task: { id: "task", contextId: "draft", status: { state: "working" }, history: [], artifactIds: [] } },
    }));
    await waitFor(async () => {
      const snapshot = await store.load(FIRST_AGENT.id, "draft");
      expect(snapshot?.conversation.tasks.task?.status.state).toBe("working");
      expect(snapshot?.localDraft).toBeUndefined();
    });
  });

  it.each(["first page", "next page", "refresh", "custom store"])("persists confirmation from the %s for only the listed agent and context", async (source) => {
    const draft = createAionConversationSnapshot(remoteConversation("draft"), { localDraft: true });
    const otherAgent = createAionConversationSnapshot({ ...draft.conversation, agent: SECOND_AGENT }, { localDraft: true });
    const otherDraft = createAionConversationSnapshot(remoteConversation("other"), { localDraft: true });
    const memory = createInMemoryAionConversationStore([draft, otherAgent, otherDraft]);
    const store = source === "custom store" ? { ...memory, confirmDrafts: undefined } : memory;
    const confirmed = { contexts: [remoteContext("draft", "2026-09-03T14:00:00Z")] };
    const list = vi.fn<AionConversationDirectory["list"]>().mockResolvedValue(confirmed);
    if (source === "next page" || source === "refresh") list.mockResolvedValueOnce({ contexts: [], nextOffset: 1 });
    const directory: AionConversationDirectory = {
      list,
      load: () => Promise.reject(new AionConversationDirectoryError("context_not_found", "Missing", false)),
    };
    const hook = renderHook(() => useAionConversations({ store, directory, agent: FIRST_AGENT }));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    if (source === "next page") await act(() => hook.result.current.loadMoreConversations());
    if (source === "refresh") await act(() => hook.result.current.refreshMetadata());
    await waitFor(async () => expect((await store.load(FIRST_AGENT.id, "draft"))?.localDraft).toBeUndefined());
    expect(hook.result.current.summaries.find((item) => item.contextId === "draft")).toMatchObject({ contextId: "draft" });
    expect(hook.result.current.summaries.find((item) => item.contextId === "draft")?.localDraft).toBeUndefined();
    expect((await store.load(FIRST_AGENT.id, "other"))?.localDraft).toBe(true);
    expect((await store.load(SECOND_AGENT.id, "draft"))?.localDraft).toBe(true);
    hook.unmount();

    // A delayed writer with an older view of this draft cannot reopen a deleted server thread.
    await store.save(FIRST_AGENT.id, draft);
    list.mockResolvedValue({ contexts: [] });
    const unavailable = vi.fn();
    const reopened = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, selectedContextId: "draft", onContextUnavailable: unavailable,
    }));
    await waitFor(() => expect(unavailable).toHaveBeenCalled());
    expect(reopened.result.current.conversation).toBeUndefined();
  });

  it("honors access denial when a saved draft is selected", async () => {
    const draft = createAionConversationSnapshot(remoteConversation("draft"), { localDraft: true });
    const store = createInMemoryAionConversationStore([draft]);
    const unavailable = vi.fn();
    const directory: AionConversationDirectory = {
      list: () => Promise.resolve({ contexts: [] }),
      load: () => Promise.reject(new AionConversationDirectoryError("access_denied", "Denied", false)),
    };
    const hook = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, selectedContextId: "draft", onContextUnavailable: unavailable,
    }));
    await waitFor(() => expect(unavailable).toHaveBeenCalled());
    expect(hook.result.current.conversation).toBeUndefined();
  });

  it("ignores a denial from a superseded thread lookup", async () => {
    const store = createInMemoryAionConversationStore();
    let deny!: (error: Error) => void;
    const previous = new Promise<never>((_, reject) => { deny = reject; });
    const load = vi.fn<AionConversationDirectory["load"]>()
      .mockReturnValueOnce(previous).mockResolvedValueOnce(remoteResult("current"));
    const directory: AionConversationDirectory = { list: () => Promise.resolve({ contexts: [] }), load };
    const unavailable = vi.fn();
    const hook = renderHook(({ selectedContextId }) => useAionConversations({
      store, directory, agent: FIRST_AGENT, selectedContextId, onContextUnavailable: unavailable,
    }), { initialProps: { selectedContextId: "previous" } });
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    hook.rerender({ selectedContextId: "current" });
    await waitFor(() => expect(hook.result.current.conversation?.contextId).toBe("current"));
    await act(async () => {
      deny(new AionConversationDirectoryError("access_denied", "Previous thread denied", false));
      await previous.catch(() => undefined);
    });
    expect(unavailable).not.toHaveBeenCalled();
    expect(hook.result.current.conversation?.contextId).toBe("current");
  });

  it("honors a directory confirmation that arrives while the selected context is loading", async () => {
    const draft = createAionConversationSnapshot(remoteConversation("draft"), { localDraft: true });
    const store = createInMemoryAionConversationStore([draft]);
    const listing = deferredPage();
    let rejectLoad!: (error: Error) => void;
    const loading = new Promise<never>((_, reject) => { rejectLoad = reject; });
    const load = vi.fn(() => loading);
    const directory: AionConversationDirectory = { list: () => listing.promise, load };
    const unavailable = vi.fn();
    const hook = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, selectedContextId: "draft", onContextUnavailable: unavailable,
    }));
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    await act(async () => {
      listing.resolve({ contexts: [remoteContext("draft", "2026-09-03T14:00:00Z")] });
      rejectLoad(new AionConversationDirectoryError("context_not_found", "Missing", false));
      await listing.promise;
    });
    await waitFor(() => expect(unavailable).toHaveBeenCalled());
    expect(hook.result.current.conversation).toBeUndefined();
  });

  it("waits for pagination before refreshing all loaded metadata", async () => {
    const store = createInMemoryAionConversationStore();
    const firstPage = {
      contexts: [remoteContext("context-1", "2026-09-03T14:00:00Z")],
      nextOffset: 1,
    };
    const secondPage = {
      contexts: [remoteContext("context-2", "2026-09-03T13:00:00Z")],
    };
    const pending = deferredPage();
    let pageSignal: AbortSignal | undefined;
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce((_agent, options) => {
        pageSignal = options?.signal;
        return pending.promise;
      })
      .mockResolvedValueOnce(firstPage)
      .mockResolvedValueOnce(secondPage);
    const directory: AionConversationDirectory = {
      list,
      load: (_agent, contextId) => Promise.resolve(remoteResult(contextId)),
    };
    const { result } = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, directoryPageSize: 1,
    }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => result.current.selectConversation("context-1"));
    const selected = result.current.conversation;
    let pagination: Promise<void>;
    let refresh: Promise<void>;
    act(() => { pagination = result.current.loadMoreConversations(); });
    expect(result.current.status).toBe("loading");
    act(() => { refresh = result.current.refreshMetadata(); });
    expect(pageSignal?.aborted).toBe(false);
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.resolve(secondPage);
      await pagination;
      await refresh;
    });
    expect(list).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe("ready");
    expect(result.current.summaries.map((row) => row.contextId))
      .toEqual(["context-1", "context-2"]);
    expect(result.current.hasMoreConversations).toBe(false);
    expect(result.current.selectedContextId).toBe("context-1");
    expect(result.current.conversation).toBe(selected);
    list.mockRejectedValueOnce(new Error("Background refresh unavailable"));
    await act(async () => result.current.refreshMetadata());
    expect(result.current.status).toBe("ready");
    expect(result.current.error).toBeUndefined();
    expect(result.current.conversation).toBe(selected);
  });

  it.each([
    { waiting: true, cleanup: "unmount" },
    { waiting: false, cleanup: "unmount" },
    { waiting: true, cleanup: "agent" },
    { waiting: false, cleanup: "agent" },
    { waiting: true, cleanup: "directory" },
    { waiting: false, cleanup: "directory" },
  ])("cancels obsolete refresh on $cleanup (waiting: $waiting)", async ({
    waiting, cleanup,
  }) => {
    const store = createInMemoryAionConversationStore();
    const firstPage = {
      contexts: [remoteContext("context-1", "2026-09-03T14:00:00Z")],
      nextOffset: 1,
    };
    const pending = deferredPage();
    let pendingSignal: AbortSignal | undefined;
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValue(firstPage)
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce((_agent, options) => {
        pendingSignal = options?.signal;
        return pending.promise;
      });
    const directory: AionConversationDirectory = {
      list,
      load: (_agent, contextId) => Promise.resolve(remoteResult(contextId)),
    };
    const { result, rerender, unmount } = renderHook((props) =>
      useAionConversations({ store, directoryPageSize: 1, ...props }),
      { initialProps: { agent: FIRST_AGENT, directory } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    let pagination: Promise<void> | undefined;
    if (waiting) {
      act(() => { pagination = result.current.loadMoreConversations(); });
    }
    let refresh: Promise<void>;
    act(() => { refresh = result.current.refreshMetadata(); });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    if (cleanup === "unmount") unmount();
    else {
      rerender({
        agent: cleanup === "agent" ? SECOND_AGENT : FIRST_AGENT,
        directory: cleanup === "directory" ? { ...directory } : directory,
      });
      await waitFor(() => expect(result.current.status).toBe("ready"));
    }
    expect(pendingSignal?.aborted).toBe(true);
    await act(async () => {
      // Even a directory that ignores cancellation cannot publish stale data
      // or start a queued refresh after the hook's scope has ended.
      pending.resolve({ contexts: [{ ...firstPage.contexts[0]!, title: "Stale" }] });
      await pagination;
      await refresh;
    });
    expect(list).toHaveBeenCalledTimes(cleanup === "unmount" ? 2 : 3);
    if (cleanup !== "unmount") {
      expect(result.current.status).toBe("ready");
      expect(result.current.summaries[0]?.generatedTitle).toBeNull();
    }
  });

  it("lets pagination supersede a slow refresh without losing the new page", async () => {
    const store = createInMemoryAionConversationStore();
    const firstPage = {
      contexts: [remoteContext("context-1", "2026-09-03T14:00:00Z")],
      nextOffset: 1,
    };
    const pending = deferredPage();
    let refreshSignal: AbortSignal | undefined;
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce((_agent, options) => {
        refreshSignal = options?.signal;
        return pending.promise;
      })
      .mockResolvedValueOnce({
        contexts: [remoteContext("context-2", "2026-09-03T13:00:00Z")],
      });
    const directory: AionConversationDirectory = {
      list,
      load: (_agent, contextId) => Promise.resolve(remoteResult(contextId)),
    };
    const { result } = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, directoryPageSize: 1,
    }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    let refresh: Promise<void>;
    act(() => { refresh = result.current.refreshMetadata(); });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await act(async () => result.current.loadMoreConversations());
    expect(refreshSignal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve(firstPage);
      await refresh;
    });
    expect(result.current.status).toBe("ready");
    expect(result.current.summaries.map((row) => row.contextId))
      .toEqual(["context-1", "context-2"]);
    expect(result.current.hasMoreConversations).toBe(false);
  });

  it("refreshes generated metadata across loaded pages without changing chat or caching generated titles", async () => {
    const store = createInMemoryAionConversationStore();
    let enabled = true;
    const directory: AionConversationDirectory = {
      list: (_agent, options = {}) => {
        const offset = options.offset ?? 0;
        return Promise.resolve({ contexts: [{
          ...remoteContext(`context-${offset + 1}`, "2026-09-03T14:00:00.000Z"),
          title: enabled ? `Generated ${offset + 1}` : null,
        }], nextOffset: offset === 0 ? 1 : undefined });
      },
      load: (_agent, contextId) => Promise.resolve({ ...remoteResult(contextId),
        title: enabled ? "Generated 2" : null }),
    };
    const { result } = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, directoryPageSize: 1,
    }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.summaries[0]?.generatedTitle).toBe("Generated 1");
    await act(async () => result.current.loadMoreConversations());
    await act(async () => result.current.selectConversation("context-2"));
    const selected = result.current.conversation!;
    act(() => result.current.saveConversation(selected));
    expect(result.current.summaries.find((row) => row.contextId === "context-2")?.generatedTitle).toBe("Generated 2");
    expect((await store.load(FIRST_AGENT.id, "context-2"))?.title).toBe("Daily status");
    enabled = false;
    await act(async () => result.current.refreshMetadata());
    expect(result.current.summaries).toHaveLength(2);
    expect(result.current.summaries.map((row) => row.generatedTitle)).toEqual([null, null]);
    expect(result.current.selectedContextId).toBe("context-2");
    expect(result.current.conversation).toBe(selected);
  });

  it("creates a context before use and persists updates", async () => {
    const store = createInMemoryAionConversationStore();
    const timestamps = [
      "2026-09-03T12:00:00.000Z",
      "2026-09-03T12:01:00.000Z",
    ];
    let timestampIndex = 0;
    const { result } = renderHook(() =>
      useAionConversations({
        store,
        agent: FIRST_AGENT,
        createId: () => "context-1",
        now: () => timestamps[timestampIndex++]!,
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => {
      result.current.createConversation();
    });

    expect(result.current.selectedContextId).toBe("context-1");
    expect(result.current.conversation?.contextId).toBe("context-1");
    expect(result.current.conversation?.agent).toBe(FIRST_AGENT);
    act(() => {
      const current = result.current.conversation;
      if (!current) {
        throw new Error("Expected a selected conversation.");
      }
      result.current.saveConversation(withMessage(current));
    });
    await waitFor(async () => {
      const saved = await store.load("distribution-1", "context-1");
      expect(saved?.title).toBe("Daily status");
      expect(saved?.updatedAt).toBe("2026-09-03T12:01:00.000Z");
    });
    expect(result.current.summaries[0]?.updatedAt)
      .toBe("2026-09-03T12:01:00.000Z");
  });

  it("does not create a context for an unavailable agent", async () => {
    const store = createInMemoryAionConversationStore();
    const { result } = renderHook(() =>
      useAionConversations({
        store,
        agent: UNAVAILABLE_AGENT,
        createId: () => "context-1",
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    let contextId: string | undefined;
    act(() => {
      contextId = result.current.createConversation();
    });

    expect(contextId).toBeUndefined();
    expect(result.current.summaries).toEqual([]);
    await expect(store.load(FIRST_AGENT.id, "context-1")).resolves.toBeNull();
  });

  it("partitions history when the selected agent changes", async () => {
    const store = createInMemoryAionConversationStore();
    const { result, rerender } = renderHook(
      ({ agent }: { agent: ChatAgent }) =>
        useAionConversations({
          store,
          agent,
          createId: () => "context-1",
        }),
      { initialProps: { agent: FIRST_AGENT } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => {
      result.current.createConversation();
    });
    await waitFor(() => expect(result.current.summaries).toHaveLength(1));

    rerender({ agent: SECOND_AGENT });

    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.summaries).toEqual([]);
    expect(result.current.conversation).toBeUndefined();
  });

  it("restores and removes a selected context through the store", async () => {
    const store = createInMemoryAionConversationStore();
    const { result } = renderHook(() =>
      useAionConversations({
        store,
        agent: FIRST_AGENT,
        createId: () => "context-1",
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => {
      result.current.createConversation();
    });
    await waitFor(async () => {
      expect(
        await store.load("distribution-1", "context-1"),
      ).not.toBeNull();
    });
    act(() => result.current.clearSelection());

    await act(async () => result.current.selectConversation("context-1"));
    expect(result.current.conversation?.contextId).toBe("context-1");

    await act(async () => result.current.removeConversation("context-1"));
    expect(result.current.summaries).toEqual([]);
    expect(result.current.conversation).toBeUndefined();
  });

  it("revalidates cache and hydrates only after selection", async () => {
    const cachedConversation = remoteConversation("context-1");
    const staleConversation = remoteConversation("context-stale");
    const store = createInMemoryAionConversationStore([
      createAionConversationSnapshot(cachedConversation, {
        updatedAt: "2026-09-03T12:00:00.000Z",
      }),
      createAionConversationSnapshot(staleConversation, {
        updatedAt: "2026-09-02T12:00:00.000Z",
      }),
    ]);
    const load = vi.fn((_: ChatAgent, contextId: string) =>
      Promise.resolve(remoteResult(contextId)),
    );
    const directory: AionConversationDirectory = {
      list: () =>
        Promise.resolve({
          contexts: [
            remoteContext(
              "context-1",
              "2026-09-03T15:00:00.000Z",
            ),
            remoteContext(
              "context-2",
              "2026-09-03T14:00:00.000Z",
            ),
          ],
        }),
      load,
    };
    const { result } = renderHook(() =>
      useAionConversations({ store, directory, agent: FIRST_AGENT }),
    );

    await waitFor(() => expect(result.current.status).toBe("ready"));

    expect(result.current.summaries.map((summary) => summary.contextId))
      .toEqual(["context-1", "context-2"]);
    expect(result.current.summaries[0]?.title).toBe("Daily status");
    expect(result.current.summaries[0]?.updatedAt)
      .toBe("2026-09-03T15:00:00.000Z");
    expect(result.current.summaries[1]).toMatchObject({
      title: "Conversation",
      updatedAt: "2026-09-03T14:00:00.000Z",
    });
    expect(load).not.toHaveBeenCalled();

    await act(async () => result.current.selectConversation("context-2"));

    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current.conversation?.contextId).toBe("context-2");
    expect(await store.load("distribution-1", "context-2"))
      .toMatchObject({ updatedAt: "2026-09-03T14:00:00.000Z" });
  });

  it("reopens a new context locally until the directory lists it", async () => {
    const store = createInMemoryAionConversationStore();
    let remoteContexts: readonly ReturnType<typeof remoteContext>[] = [];
    let observedLoadSignal: AbortSignal | undefined;
    const load = vi.fn(
      (
        _: ChatAgent,
        contextId: string,
        options?: AionConversationDirectoryLoadOptions,
      ) => {
        observedLoadSignal = options?.signal;
        return Promise.resolve(remoteResult(contextId));
      },
    );
    const directory: AionConversationDirectory = {
      list: () => Promise.resolve({ contexts: remoteContexts }),
      load,
    };
    const { result } = renderHook(() =>
      useAionConversations({
        store,
        directory,
        agent: FIRST_AGENT,
        createId: () => "context-new",
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => {
      result.current.createConversation();
      result.current.clearSelection();
    });
    await act(async () => result.current.selectConversation("context-new"));

    expect(load).not.toHaveBeenCalled();
    expect(result.current.conversation?.contextId).toBe("context-new");

    remoteContexts = [
      remoteContext("context-new", "2026-09-03T14:00:00.000Z"),
    ];
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => result.current.selectConversation("context-new"));

    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0]?.slice(0, 2)).toEqual([
      FIRST_AGENT,
      "context-new",
    ]);
    expect(observedLoadSignal).toBeInstanceOf(AbortSignal);
  });

  it("loads remote context pages in order", async () => {
    const store = createInMemoryAionConversationStore();
    const list = vi.fn(
      (_: ChatAgent, options: AionConversationDirectoryListOptions = {}) => {
        const offset = options.offset ?? 0;
        return Promise.resolve(
          offset === 0
            ? {
                contexts: [
                  remoteContext(
                    "context-2",
                    "2026-09-03T14:00:00.000Z",
                  ),
                ],
                nextOffset: 1,
              }
            : {
                contexts: [
                  remoteContext(
                    "context-1",
                    "2026-09-03T13:00:00.000Z",
                  ),
                ],
              },
        );
      },
    );
    const directory: AionConversationDirectory = {
      list,
      load: (_agent, contextId) =>
        Promise.resolve(remoteResult(contextId)),
    };
    const { result } = renderHook(() =>
      useAionConversations({
        store,
        directory,
        agent: FIRST_AGENT,
        directoryPageSize: 1,
      }),
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    expect(result.current.hasMoreConversations).toBe(true);
    await act(async () => result.current.loadMoreConversations());

    expect(result.current.summaries.map((summary) => summary.contextId))
      .toEqual(["context-2", "context-1"]);
    expect(result.current.hasMoreConversations).toBe(false);
    expect(list).toHaveBeenLastCalledWith(
      FIRST_AGENT,
      expect.objectContaining({ offset: 1, limit: 1 }),
    );
  });

  it("retires a failed page when a refresh changes its cursor", async () => {
    const store = createInMemoryAionConversationStore();
    const contexts = [remoteContext("selected", "2026-09-03T14:00:00Z")];
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValueOnce({ contexts, nextOffset: 1 })
      .mockRejectedValueOnce(new Error("Could not load more"))
      .mockResolvedValueOnce({ contexts })
      .mockResolvedValueOnce({ contexts, nextOffset: 1 });
    const directory: AionConversationDirectory = { list, load: () => Promise.resolve(remoteResult("selected")) };
    const { result } = renderHook(() => useAionConversations({
      store, directory, agent: FIRST_AGENT, selectedContextId: "selected", directoryPageSize: 1,
    }));
    await waitFor(() => expect(result.current.hasMoreConversations && result.current.conversation).toBeTruthy());
    await act(() => result.current.loadMoreConversations());
    expect(result.current.error?.message).toBe("Could not load more");
    await act(() => result.current.refreshMetadata());
    expect(result.current.hasMoreConversations).toBe(false);
    await act(() => result.current.refreshMetadata());
    expect(result.current.hasMoreConversations).toBe(true);
    expect(result.current.error).toBeUndefined();
    expect(result.current.conversation?.contextId).toBe("selected");
  });

  it("keeps locally created drafts visible when the first page fails", async () => {
    const store = createInMemoryAionConversationStore();
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValueOnce({ contexts: [] })
      .mockRejectedValueOnce(new Error("List unavailable"))
      .mockResolvedValueOnce({ contexts: [remoteContext("other", "2026-09-03T14:00:00Z")] });
    const load = vi.fn<AionConversationDirectory["load"]>();
    const directory = { list, load };
    const { result } = renderHook(() => useAionConversations({
      agent: FIRST_AGENT, directory, store, createId: () => "draft",
    }));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => { result.current.createConversation(); result.current.reload(); });
    await waitFor(() => expect(result.current.error?.message).toBe("List unavailable"));
    expect(result.current.summaries.map((row) => row.contextId)).toEqual(["draft"]);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.summaries.map((row) => row.contextId)).toEqual(["draft", "other"]));
    expect(result.current.error).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("ignores a first-page retry from a previous directory for the same agent", async () => {
    const store = createInMemoryAionConversationStore();
    const pending = deferredPage();
    const list = vi.fn<AionConversationDirectory["list"]>()
      .mockRejectedValueOnce(new Error("List unavailable")).mockReturnValueOnce(pending.promise);
    const load = vi.fn<AionConversationDirectory["load"]>().mockResolvedValue(remoteResult("saved"));
    const latest = vi.fn<AionConversationDirectory["list"]>()
      .mockResolvedValue({ contexts: [remoteContext("current", "2026-09-03T14:00:00Z")] });
    const hook = renderHook(({ directory }) => useAionConversations({
      agent: FIRST_AGENT, directory, store, selectedContextId: "saved",
    }), { initialProps: { directory: { list, load } } });
    await waitFor(() => expect(hook.result.current.error?.message).toBe("List unavailable"));
    const retryPrevious = hook.result.current.retry;
    act(retryPrevious);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    hook.rerender({ directory: { list: latest, load } });
    await waitFor(() => expect(hook.result.current.summaries.some((row) => row.contextId === "current")).toBe(true));
    await act(async () => {
      pending.resolve({ contexts: [remoteContext("old", "2026-09-03T13:00:00Z")] });
      await pending.promise;
      retryPrevious();
    });
    expect(list.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(list).toHaveBeenCalledTimes(2);
    expect(latest).toHaveBeenCalledOnce();
    expect(hook.result.current.summaries.some((row) => row.contextId === "old")).toBe(false);
    expect(hook.result.current.conversation?.contextId).toBe("saved");
    expect(hook.result.current.error).toBeUndefined();
  });

  it("keeps a fixed context usable when history is unavailable", async () => {
    const store = createInMemoryAionConversationStore();
    const directory: AionConversationDirectory = {
      list: () => Promise.resolve({ contexts: [] }),
      load: () => Promise.reject(new Error("Unavailable")),
    };
    const { result } = renderHook(() =>
      useAionConversations({
        store,
        directory,
        agent: FIRST_AGENT,
        fixedContextId: "context-fixed",
      }),
    );

    await waitFor(() => expect(result.current.status).toBe("ready"));

    expect(result.current.conversation?.contextId).toBe("context-fixed");
    expect(result.current.error).toBeInstanceOf(Error);
  });
});
