import { describe, expect, it } from "vitest";

import type { ChatAgent } from "../model";
import { prependContextTasks } from "../reducer";
import {
  AionConversationDirectoryError,
  aionConversationDirectoryResult,
  normalizeAionContextSummaries,
  normalizeAionConversationDirectoryPageRequest,
  normalizeAionRemoteConversation,
  toAionConversationDirectoryError,
} from "./directory";

const AGENT: ChatAgent = {
  id: "distribution-1",
  title: "Status agent",
  availability: "available",
};

describe("Aion conversation directory normalization", () => {
  it("retains optional authorized titles and summaries, including explicit clearing", () => {
    const page = normalizeAionContextSummaries([
      { contextId: "visible", lastActivityAt: "2026-09-12T12:00:00Z", title: "Title", summary: "Summary", summaryUpdatedAt: "2026-09-12T12:01:00Z" },
      { contextId: "hidden", lastActivityAt: "2026-09-12T12:00:00Z", title: null, summary: null, summaryUpdatedAt: null },
    ], { offset: 0, limit: 50 });
    expect(page.contexts[0]).toMatchObject({ title: "Title", summary: "Summary", summaryUpdatedAt: "2026-09-12T12:01:00Z" });
    expect(page.contexts[1]).toMatchObject({ title: null, summary: null, summaryUpdatedAt: null });
  });
  it("validates ordered pages and derives the next offset", () => {
    const page = normalizeAionConversationDirectoryPageRequest({
      offset: 20,
      limit: 2,
    });

    const contexts = [
      {
        contextId: "context-3",
        lastActivityAt: "2026-09-03T13:00:00.000Z",
      },
      {
        contextId: "context-2",
        lastActivityAt: "2026-09-03T12:00:00.000Z",
      },
    ];

    expect(normalizeAionContextSummaries(contexts, page)).toEqual({
      contexts,
      nextOffset: 22,
    });
    expect(() =>
      normalizeAionContextSummaries(
        [contexts[0], contexts[0]],
        page,
      ),
    ).toThrow(AionConversationDirectoryError);
    expect(() =>
      normalizeAionContextSummaries(["context-3"], page),
    ).toThrow(AionConversationDirectoryError);
  });

  const contextId = "ctx";
  const message = (messageId: string, role: string, text: string) => ({ messageId, role, parts: [{ text }] });
  const artifact = (artifactId: string, text: string, source?: string) => ({
    artifactId, parts: [{ text }], metadata: source ? { "aion:sourceMessageId": source } : undefined,
  });
  const task = (id: string, history: unknown[], artifacts: unknown[], state = "completed") => ({
    id, contextId, history, artifacts, status: { state },
  });
  const restore = (tasks: unknown[], nextPageToken = "") => normalizeAionRemoteConversation({
    contextId, tasks, nextPageToken, lastActivityAt: "2026-12-03T12:00:00Z",
  }, AGENT, contextId, () => "event").conversation;

  it("renders the returned task history in order and never repeats a projected reply", () => {
    const older = task("old", [message("q1", "user", "one"), message("a1", "agent", "first"),
      message("q2", "user", "two"), message("projected-2", "agent", "second")], [artifact("aion:assistant-answer", "first", "a1"),
      artifact("aion:stream-delta", "second")]);
    const active = task("working", [message("q3", "user", "three")], [artifact("aion:stream-delta", "partial")], "working");
    const page = restore([older, active], "cursor");
    expect(page.messages.flatMap((m) => m.parts.map((p) => p.type === "text" && p.text)))
      .toEqual(["one", "first", "two", "second", "three"]);
    expect(page.tasks.old?.history).toHaveLength(4);
    expect(page.messages.map((m) => m.taskId)).toEqual(["old", "old", "old", "old", "working"]);
    expect(page.olderTasksPageToken).toBe("cursor");
    expect(Object.keys(page.artifacts)).toContain("working:aion:stream-delta");
    expect(restore([older]).messages.at(-1)?.id).toBe(page.messages[3]?.id);
  });

  it("does not manufacture history from a task’s entries in the artifact inspector", () => {
    const q = message("q", "user", "question");
    const both = [artifact("aion:assistant-answer", "  "), artifact("aion:stream-delta", "stream")];
    expect(restore([task("a", [q], both)]).messages).toHaveLength(1);
    expect(restore([task("a", [q, message("a", "agent", "answer")], both)]).messages).toHaveLength(2);
    expect(restore([task("a", [], both)]).messages).toHaveLength(0);
    expect(restore([task("a", [q], [artifact("aion:stream-delta", "inspect only")])]).messages).toHaveLength(1);
  });

  it("keeps an actionable status prompt on its original resumable task", () => {
    const pending = { ...task("real", [], [], "input-required"), status: {
      state: "input-required", message: message("prompt", "agent", "Which project?"),
    } };
    const page = restore([pending]);
    expect(page.messages.map((m) => m.id)).toEqual(["prompt"]);
    expect(page.tasks.real?.history).toEqual([]);
    expect(page.tasks.real?.status.message?.taskId).toBe("real");
  });

  it("prepends older whole tasks without replacing a more recent snapshot of a shared ID", () => {
    const t = (id: string, text: string) => task(id, [message(id + "-q", "agent", text)],
      [artifact("report", text)]);
    const current = restore([t("two", "updated"), t("three", "new")], "older");
    const result = prependContextTasks(current, restore([t("one", "old"), t("two", "stale")]));
    expect(result.messages.map((m) => m.taskId)).toEqual(["one", "two", "three"]);
    expect(result.tasks.two).toBe(current.tasks.two);
    expect(Object.keys(result.artifacts)).toEqual(["one:report", "two:report", "three:report"]);
    expect(result.olderTasksPageToken).toBeUndefined();
  });

  it("rejects duplicate and foreign tasks", () => {
    const first = task("first", [], []);
    expect(() => restore([first, first])).toThrow(AionConversationDirectoryError);
    expect(() => restore([{ ...first, contextId: "foreign" }])).toThrow(AionConversationDirectoryError);
  });

  it("maps protocol and transport failures to redaction-safe errors", () => {
    expect(() =>
      aionConversationDirectoryResult(
        { id: "request-1", error: { code: -32011 } },
        "request-1",
      ),
    ).toThrow(
      expect.objectContaining({ code: "access_denied", retryable: false }),
    );
    expect(toAionConversationDirectoryError(new Error("HTTP 503")))
      .toMatchObject({ code: "directory_failed", retryable: true });
    expect(
      toAionConversationDirectoryError({
        chatError: { code: "a2a_request_failed", retryable: true },
      }),
    ).toMatchObject({ code: "directory_failed", retryable: true });
    expect(
      toAionConversationDirectoryError(
        new Error("Bearer secret-value was forbidden"),
      ),
    ).toMatchObject({ code: "access_denied", retryable: false });
  });
});
