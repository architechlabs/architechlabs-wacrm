/**
 * Session-scoped cache for the Inbox conversation list.
 *
 * Lives at module level so it survives client-side navigation — this
 * is what makes Inbox → Contacts → Inbox render instantly instead of
 * re-downloading and re-rendering thousands of rows. Unlike the
 * billing cache there is NO freshness skip: the list always
 * revalidates in the background on mount, because realtime events
 * received while the inbox was unmounted are simply lost (the
 * subscription lives inside the inbox page) and only a refetch
 * converges state. The cache exists purely for instant first paint.
 *
 * Keying: account + line. `useAuth().accountId` reflects the
 * impersonated org for platform owners, so workspaces can never
 * cross-contaminate. Line-level keying because the list only ever
 * shows one WhatsApp line at a time.
 */

import type { Conversation } from "@/types";

const cache = new Map<string, Conversation[]>();

export function conversationCacheKey(
  accountId: string,
  whatsappConfigId: string,
): string {
  return `${accountId}:${whatsappConfigId}`;
}

export function readConversationCache(
  key: string,
): Conversation[] | undefined {
  return cache.get(key);
}

export function writeConversationCache(
  key: string,
  conversations: Conversation[],
): void {
  cache.set(key, conversations);
}

/** Test-only escape hatch. */
export function clearConversationCacheForTests(): void {
  cache.clear();
}
