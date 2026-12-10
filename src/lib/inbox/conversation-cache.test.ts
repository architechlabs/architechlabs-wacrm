import { afterEach, describe, expect, it } from "vitest";
import {
  clearConversationCacheForTests,
  conversationCacheKey,
  readConversationCache,
  writeConversationCache,
} from "./conversation-cache";
import type { Conversation } from "@/types";

function sampleConversation(id: string): Conversation {
  return {
    id,
    user_id: "u1",
    contact_id: "ct1",
    status: "open",
    unread_count: 0,
    created_at: "",
    updated_at: "",
  };
}

afterEach(() => {
  clearConversationCacheForTests();
});

describe("conversationCacheKey", () => {
  it("isolates by account and line", () => {
    const base = conversationCacheKey("a1", "l1");
    expect(conversationCacheKey("a2", "l1")).not.toBe(base);
    expect(conversationCacheKey("a1", "l2")).not.toBe(base);
    expect(conversationCacheKey("a1", "l1")).toBe(base);
  });
});

describe("read/write", () => {
  it("round-trips the conversation list", () => {
    const key = conversationCacheKey("a1", "l1");
    const convs = [sampleConversation("c1"), sampleConversation("c2")];
    writeConversationCache(key, convs);
    expect(readConversationCache(key)).toBe(convs);
  });

  it("does not leak across accounts or lines", () => {
    writeConversationCache(conversationCacheKey("a1", "l1"), [sampleConversation("c1")]);
    expect(readConversationCache(conversationCacheKey("a2", "l1"))).toBeUndefined();
    expect(readConversationCache(conversationCacheKey("a1", "l2"))).toBeUndefined();
  });

  it("returns undefined for absent keys", () => {
    expect(readConversationCache("nope")).toBeUndefined();
  });
});
