"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { readWithTimeout } from "@/lib/http/read-with-timeout";
import {
  CONVERSATION_SELECT,
  matchesContactFilters,
  normalizeConversations,
} from "@/lib/inbox/conversations";
import {
  conversationCacheKey,
  readConversationCache,
  writeConversationCache,
} from "@/lib/inbox/conversation-cache";
import { useAuth } from "@/hooks/use-auth";
import { useDepartments } from "@/hooks/use-departments";
import { cn } from "@/lib/utils";
import type { Conversation, ConversationStatus, Tag } from "@/types";
import { Search, ChevronDown, X, Plus, Download, Loader2, Check, Users, RefreshCw, Network } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { downloadChatExport } from "@/lib/inbox/download-export";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Merge additional rows into the parent's conversation state by id
   * (used by the background completion tier of the two-tier load).
   * Unlike onConversationsLoaded this must NOT replace wholesale —
   * rows already in state may carry fresher realtime patches.
   */
  onConversationsMerge?: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
  onNewMessage?: () => void;
  onNewGroup?: () => void;
  /** Selected WhatsApp line. Undefined while the line list is loading. */
  whatsappConfigId?: string | null;
  lineReady?: boolean;
}

const STATUS_COLORS: Record<ConversationStatus, string> = {
  open: "bg-primary",
  pending: "bg-amber-500",
  closed: "bg-muted-foreground",
};



type InboxFilter = ConversationStatus | "all" | "unread" | "awaiting_reply";
type InboxTag = Pick<Tag, "id" | "name" | "color">;

/** Rows in the first (blocking) page of the two-tier conversation load. */
const FIRST_PAGE_SIZE = 100;
/** Chunk size for the background completion tier. */
const COMPLETION_PAGE_SIZE = 1000;
/** Max conversation rows rendered to the DOM at once — the data model
 *  is complete regardless, this caps only render weight. */
const RENDER_PAGE_SIZE = 150;

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  onConversationsMerge,
  resyncToken = 0,
  onNewMessage,
  onNewGroup,
  whatsappConfigId = null,
  lineReady = true,
}: ConversationListProps) {
  const t = useTranslations("Inbox.conversationList");
  
  const [chatKindFilter, setChatKindFilter] = useState<"all" | "direct" | "groups">("all");
  const [syncingGroups, setSyncingGroups] = useState(false);

  const handleSyncGroups = useCallback(async () => {
    setSyncingGroups(true);
    try {
      const res = await fetch("/api/whatsapp/groups/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          whatsapp_config_id: whatsappConfigId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to sync WhatsApp groups");
        return;
      }
      toast.success(`Synced ${data.synced ?? 0} WhatsApp group(s)`);
    } catch {
      toast.error("Failed to sync WhatsApp groups");
    } finally {
      setSyncingGroups(false);
    }
  }, [whatsappConfigId]);

  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(() => [
    { label: t("filterAll"), value: "all" },
    { label: t("filterUnread"), value: "unread" },
    { label: "No reply · 24h+", value: "awaiting_reply" },
    { label: t("filterOpen"), value: "open" },
    { label: t("filterPending"), value: "pending" },
    { label: t("filterClosed"), value: "closed" },
  ], [t]);

  const { accountId, user } = useAuth();
  const userId = user?.id ?? null;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryRead, setRetryRead] = useState(0);
  /** True while the background completion tier is still pulling older
   *  conversations — the list footer shows a hint so partial search /
   *  filter results are never silently misleading. */
  const [completing, setCompleting] = useState(false);
  const [awaitingReply, setAwaitingReply] = useState<Record<string, string>>({});
  const [awaitingError, setAwaitingError] = useState(false);
  const [exportingLine, setExportingLine] = useState(false);
  // Chat selection for selective export. `selectionMode` is explicit (not
  // derived from selectedIds.size) so the dropdown entry point can enter
  // the mode before anything is picked.
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [exportingSelection, setExportingSelection] = useState(false);
  // Memoized so it only rebuilds when the array identity changes. The
  // un-memoized version re-joined every id+timestamp into a ~100KB
  // string on EVERY render — with 2,500+ conversations that was a
  // measurable render tax on each realtime patch.
  const conversationVersion = useMemo(
    () => conversations.map((c) => `${c.id}:${c.last_message_at ?? ''}`).join('|'),
    [conversations],
  );

  const handleExportLine = useCallback(async () => {
    if (!whatsappConfigId || exportingLine) return;
    setExportingLine(true);
    try {
      await downloadChatExport({ configId: whatsappConfigId });
      toast.success(t("exportReady"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("exportFailed"));
    } finally {
      setExportingLine(false);
    }
  }, [whatsappConfigId, exportingLine, t]);

  const exitSelectionMode = useCallback(() => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, []);

  // Selections are single-line by construction — the list only ever shows
  // one line, so a line switch would leave the user exporting threads they
  // can no longer see or verify. Reset instead.
  useEffect(() => {
    exitSelectionMode();
  }, [whatsappConfigId, exitSelectionMode]);

  const toggleSelected = useCallback((conversationId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(conversationId)) {
        next.delete(conversationId);
      } else {
        next.add(conversationId);
      }
      return next;
    });
  }, []);

  const enterSelectionWith = useCallback((conversationId: string) => {
    setSelectionMode(true);
    setSelectedIds((prev) => new Set(prev).add(conversationId));
  }, []);

  const handleExportSelection = useCallback(async () => {
    if (exportingSelection || selectedIds.size === 0) return;
    setExportingSelection(true);
    try {
      await downloadChatExport({ conversationIds: [...selectedIds] });
      toast.success(t("exportReady"));
      exitSelectionMode();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("exportFailed"));
    } finally {
      setExportingSelection(false);
    }
  }, [exportingSelection, selectedIds, t, exitSelectionMode]);

  useEffect(() => {
    if (!lineReady || !whatsappConfigId) return;
    const controller = new AbortController();
    let cancelled = false;
    const load = async () => {
      try {
        const supabase = createClient();
        const { data, error } = await readWithTimeout(signal => supabase
          .rpc('get_inbox_awaiting_reply', { p_whatsapp_config_id: whatsappConfigId })
          .abortSignal(signal), controller.signal);
        if (error) throw error;
        if (!cancelled) {
          setAwaitingReply(Object.fromEntries((data ?? []).map((row: { conversation_id: string; last_outbound_at: string }) => [row.conversation_id, row.last_outbound_at])));
          setAwaitingError(false);
        }
      } catch {
        if (!cancelled) { setAwaitingReply({}); setAwaitingError(true); }
      }
    };
    void load();
    const timer = setInterval(() => void load(), 60_000);
    return () => { cancelled = true; controller.abort(); clearInterval(timer); };
  }, [conversationVersion, lineReady, whatsappConfigId, resyncToken]);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<InboxTag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);
  const [departmentFilter, setDepartmentFilter] = useState<string | null>(null);
  // RLS-scoped: admins see all departments, agents only their own.
  const { departments, byId: departmentsById } = useDepartments();

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });
  const onConversationsMergeRef = useRef(onConversationsMerge);
  useEffect(() => {
    onConversationsMergeRef.current = onConversationsMerge;
  });

  // Tracks which line the cache-seed wholesale replacement ran for, so
  // resync bumps on the SAME line don't re-seed (the cache is staler
  // than the realtime-converged state by definition) while switching
  // lines still flushes foreign rows immediately.
  const seededLineRef = useRef<string | null>(null);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    const controller = new AbortController();

    (async () => {
      setLoadError(false);
      if (!lineReady) return;

      // Conversations assigned to the current user are visible through
      // conversation-scoped access (migration 110) even when the user
      // has no grant for that WhatsApp line. Load them alongside the
      // selected line — and on their own when no line is accessible.
      const loadAssigned = async (): Promise<Conversation[]> => {
        if (!userId) return [];
        const { data: assignedRows, error: assignedError } = await readWithTimeout(signal => supabase
          .from("conversations")
          .select(CONVERSATION_SELECT)
          .eq("assigned_agent_id", userId)
          .order("last_message_at", { ascending: false })
          .order("id", { ascending: true })
          .limit(FIRST_PAGE_SIZE)
          .abortSignal(signal), controller.signal);
        if (assignedError) throw new Error('Assigned conversation read failed');
        return normalizeConversations(assignedRows ?? []);
      };

      if (!whatsappConfigId) {
        if (!userId) {
          onConversationsLoadedRef.current([]);
          setLoading(false);
          return;
        }
        try {
          const assigned = await loadAssigned();
          if (cancelled) return;
          onConversationsLoadedRef.current(assigned);
        } catch {
          if (!cancelled) setLoadError(true);
        } finally {
          if (!cancelled) setLoading(false);
        }
        return;
      }

      // Instant paint from the session cache — once per line per mount.
      // Always a wholesale replacement: on line switch this is what
      // flushes the previous line's rows, and on fresh mounts state is
      // empty anyway. Everything after this point MERGES instead of
      // replacing, so seeded rows outside the first page's window never
      // vanish while the background completion is still in flight.
      if (accountId && seededLineRef.current !== whatsappConfigId) {
        seededLineRef.current = whatsappConfigId;
        const cached = readConversationCache(
          conversationCacheKey(accountId, whatsappConfigId),
        );
        onConversationsLoadedRef.current(cached ?? []);
        if (cached && cached.length > 0) setLoading(false);
      }

      const merge = onConversationsMergeRef.current ?? onConversationsLoadedRef.current;

      try {
        // Assigned chats are fetched in parallel with the line page; a
        // failure there must not blank the line list.
        const assignedPromise = loadAssigned().catch(() => [] as Conversation[]);
        // Tier 1: the most recent page only — a ~150KB payload instead
        // of the multi-MB full read this used to be. `id` tiebreak makes
        // the ordering total, which the chunked completion below relies
        // on for stable pagination.
        const { data, error } = await readWithTimeout(signal => supabase
          .from("conversations")
          .select(CONVERSATION_SELECT)
          .eq("whatsapp_config_id", whatsappConfigId)
          .order("last_message_at", { ascending: false })
          .order("id", { ascending: true })
          .limit(FIRST_PAGE_SIZE)
          .abortSignal(signal), controller.signal);

        if (cancelled) return;

        if (error) {
          throw new Error('Conversation read failed');
        }

        const assigned = await assignedPromise;
        if (cancelled) return;
        merge([...normalizeConversations(data ?? []), ...assigned]);
        if (!cancelled) setLoading(false);

        // A short first page means the list is already complete.
        if ((data ?? []).length < FIRST_PAGE_SIZE) return;

        // Tier 2: background completion. First paint already happened;
        // older conversations stream in chunk by chunk and merge by id.
        if (!cancelled) setCompleting(true);
        try {
          let offset = FIRST_PAGE_SIZE;
          for (;;) {
            const { data: chunk, error: chunkError } = await readWithTimeout(signal => supabase
              .from("conversations")
              .select(CONVERSATION_SELECT)
              .eq("whatsapp_config_id", whatsappConfigId)
              .order("last_message_at", { ascending: false })
              .order("id", { ascending: true })
              .range(offset, offset + COMPLETION_PAGE_SIZE - 1)
              .abortSignal(signal), controller.signal);

            if (cancelled) return;

            if (chunkError) {
              // Partial list — converges on the next resync/mount, so
              // just stop the indicator and log.
              console.error('Conversation completion read failed');
              return;
            }

            if ((chunk ?? []).length > 0) {
              merge(normalizeConversations(chunk ?? []));
            }
            if ((chunk ?? []).length < COMPLETION_PAGE_SIZE) return;
            offset += COMPLETION_PAGE_SIZE;
          }
        } finally {
          if (!cancelled) setCompleting(false);
        }
      } catch {
        if (!cancelled) {
          setLoadError(true);
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
    // `resyncToken` is included so the parent can force a refetch when
    // the realtime channel reconnects or the tab regains focus — catches
    // up on any events sent while the WS was disconnected or throttled.
  }, [resyncToken, retryRead, whatsappConfigId, lineReady, accountId, userId]);

  // Mirror the list into the session cache for instant paint on the
  // next visit. Only the selected line's rows belong in the line-keyed
  // cache — the list also carries assigned chats from other lines
  // (conversation-scoped access). Guards against the line-switch
  // transition frame where the new line id is active but the rows are
  // still the old line's.
  useEffect(() => {
    if (!accountId || !whatsappConfigId || conversations.length === 0) return;
    const lineRows = conversations.filter(
      (c) => !c.whatsapp_config_id || c.whatsapp_config_id === whatsappConfigId,
    );
    if (lineRows.length === 0) return;
    writeConversationCache(
      conversationCacheKey(accountId, whatsappConfigId),
      lineRows,
    );
  }, [accountId, whatsappConfigId, conversations]);

  // Tag definitions for the filter picker — loaded once so labels/colours
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("tags")
        .select("id, name, color")
        .order("name");
      if (!cancelled && data) setTags(data as InboxTag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, InboxTag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const filtered = useMemo(() => {
    let result = conversations;

    if (filter === "unread") {
      result = result.filter((c) => c.unread_count > 0);
    } else if (filter === "awaiting_reply") {
      result = result.filter((c) => Boolean(awaitingReply[c.id]));
    } else if (filter !== "all") {
      result = result.filter((c) => c.status === filter);
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (chatKindFilter === "direct") {
      result = result.filter((c) => !c.group_id);
    } else if (chatKindFilter === "groups") {
      result = result.filter((c) => Boolean(c.group_id));
    }

    if (departmentFilter) {
      result = result.filter((c) => c.department_id === departmentFilter);
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const name = c.contact?.name?.toLowerCase() ?? "";
        const phone = c.contact?.phone?.toLowerCase() ?? "";
        const groupSubject = c.group?.subject?.toLowerCase() ?? "";
        const lastMsg = c.last_message_text?.toLowerCase() ?? "";
        return (
          name.includes(q) ||
          phone.includes(q) ||
          groupSubject.includes(q) ||
          lastMsg.includes(q)
        );
      });
    }

    return result;
  }, [conversations, filter, chatKindFilter, search, selectedTagIds, selectedCompany, departmentFilter, awaitingReply]);

  // Render cap: with thousands of conversations the full DOM is the
  // render-cost bottleneck, so only the first chunk mounts; a "show
  // more" button grows it. Resets whenever the visible set changes
  // definition so the user always starts at the top of the list.
  const [renderLimit, setRenderLimit] = useState(RENDER_PAGE_SIZE);
  useEffect(() => {
    setRenderLimit(RENDER_PAGE_SIZE);
  }, [search, filter, selectedTagIds, selectedCompany, whatsappConfigId]);
  const visibleRows = filtered.slice(0, renderLimit);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters = selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="flex h-full w-full flex-col border-r border-border bg-card lg:w-80">
      {/* Search + Filter */}
      <div className="space-y-2 border-b border-border p-3">
        {(onNewMessage || onNewGroup) && (
          <div className="flex items-center gap-1.5">
            {onNewMessage && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onNewMessage}
                className="flex-1 justify-start border-primary/25 text-primary"
              >
                <Plus className="h-4 w-4" />
                {t("newMessage")}
              </Button>
            )}
            {onNewGroup && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onNewGroup}
                title="New WhatsApp Group"
                className="shrink-0 px-2.5"
              >
                <Users className="h-4 w-4" />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleSyncGroups}
              disabled={syncingGroups}
              title="Sync WhatsApp Groups from Meta"
              className="shrink-0 px-2"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", syncingGroups && "animate-spin")} />
            </Button>
          </div>
        )}
        <div className="grid grid-cols-3 gap-1 rounded-md bg-muted/60 p-0.5 text-xs">
          {(["all", "direct", "groups"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => setChatKindFilter(kind)}
              className={cn(
                "rounded px-2 py-1 font-medium capitalize transition-colors",
                chatKindFilter === kind
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {kind}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={handleSearchChange}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger className="inline-flex items-center justify-center h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground rounded-md hover:bg-muted">
                {activeFilter?.label ?? t("filterAll")}
                <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    "text-sm",
                    filter === opt.value
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedTagIds.length > 0
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("tags")}
                {selectedTagIds.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {tags.map((t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  selectedCompany
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span className="truncate">{selectedCompany ?? t("company")}</span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    "text-sm",
                    selectedCompany === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allCompanies")}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      "text-sm",
                      selectedCompany === co
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {departments.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  "inline-flex max-w-40 items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted",
                  departmentFilter
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Network className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  {departmentFilter
                    ? (departmentsById.get(departmentFilter)?.name ?? t("department"))
                    : t("department")}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="max-h-64 w-56 border-border bg-popover"
              >
                <DropdownMenuItem
                  onClick={() => setDepartmentFilter(null)}
                  className={cn(
                    "text-sm",
                    departmentFilter === null
                      ? "text-primary"
                      : "text-popover-foreground"
                  )}
                >
                  {t("allDepartments")}
                </DropdownMenuItem>
                {departments.map((d) => (
                  <DropdownMenuItem
                    key={d.id}
                    onClick={() => setDepartmentFilter(d.id)}
                    className={cn(
                      "text-sm",
                      departmentFilter === d.id
                        ? "text-primary"
                        : "text-popover-foreground"
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: d.color ?? "#64748b" }}
                      />
                      <span className="truncate">{d.name}</span>
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Chat export menu — line-wide archive in one click, or entry
              into selection mode for picking specific chats. Rendered only
              once a line is actually selected; the server scopes the
              content to exactly what the user may see (RLS). */}
          {whatsappConfigId && (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={t("exportAllChats")}
                title={t("exportAllChats")}
                disabled={exportingLine}
                className="ml-auto inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60"
              >
                {exportingLine ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="border-border bg-popover">
                <DropdownMenuItem
                  onClick={handleExportLine}
                  className="text-sm text-popover-foreground"
                >
                  {t("exportAllChats")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setSelectionMode(true)}
                  className="text-sm text-popover-foreground"
                >
                  {t("selectChatsToExport")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: tag?.color ?? "var(--muted-foreground)" }}
                  />
                  <span className="max-w-24 truncate">{tag?.name ?? t("tags")}</span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground hover:bg-muted/70"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="px-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              {t("clearAll")}
            </button>
          </div>
        )}
      </div>

      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 flex-1">
        {loadError && (
          <div role="alert" className="p-3 text-sm text-muted-foreground">
            Conversations could not be refreshed. Your saved conversations have not been removed.
            <Button variant="outline" size="sm" onClick={() => setRetryRead(n => n + 1)}>Retry</Button>
          </div>
        )}
        {awaitingError && <p role="alert" className="p-3 text-xs text-muted-foreground">Could not check conversations awaiting a reply.</p>}
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 && !loadError ? (
          <div className="px-4 py-12 text-center">
            <p className="text-sm text-muted-foreground">{t("noConversations")}</p>
          </div>
        ) : (
          <div className="flex flex-col">
            {visibleRows.map((conv) => (
              <ConversationItem
                key={conv.id}
                conversation={conv}
                isActive={conv.id === activeConversationId}
                onSelect={handleSelect}
                awaitingSince={awaitingReply[conv.id]}
                selectionMode={selectionMode}
                isSelected={selectedIds.has(conv.id)}
                onToggleSelect={toggleSelected}
                onEnterSelection={enterSelectionWith}
                department={
                  conv.department_id
                    ? (departmentsById.get(conv.department_id) ?? null)
                    : null
                }
                t={t}
              />
            ))}
            {filtered.length > visibleRows.length && (
              <button
                type="button"
                onClick={() => setRenderLimit((n) => n + RENDER_PAGE_SIZE)}
                className="px-4 py-2.5 text-center text-xs font-medium text-primary hover:bg-muted/60"
              >
                {t("showMore", { count: filtered.length - visibleRows.length })}
              </button>
            )}
            {completing && (
              <p className="flex items-center justify-center gap-1.5 px-4 py-2 text-[11px] text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t("loadingAll")}
              </p>
            )}
          </div>
        )}
      </ScrollArea>

      {/* Selection action bar — sticky at the bottom of the pane while
          selection mode is active. Select-all operates on the currently
          FILTERED rows, so filtering by tag/company first and selecting
          all doubles as a filtered bulk export. */}
      {selectionMode && (
        <div className="flex items-center gap-2 border-t border-border px-3 py-2">
          <span className="shrink-0 text-xs text-muted-foreground">
            {t("selectedCount", { count: selectedIds.size })}
          </span>
          <button
            type="button"
            onClick={() => {
              const visibleIds = filtered.map((c) => c.id);
              const allVisible = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
              setSelectedIds((prev) => {
                const next = new Set(prev);
                if (allVisible) {
                  for (const id of visibleIds) next.delete(id);
                } else {
                  for (const id of visibleIds) next.add(id);
                }
                return next;
              });
            }}
            className="shrink-0 text-xs text-primary hover:underline"
          >
            {filtered.length > 0 && filtered.every((c) => selectedIds.has(c.id))
              ? t("deselectAll")
              : t("selectAll")}
          </button>
          <div className="ml-auto flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              onClick={handleExportSelection}
              disabled={selectedIds.size === 0 || exportingSelection}
              className="h-7 gap-1 px-2 text-xs"
            >
              {exportingSelection ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {t("exportSelected")}
            </Button>
            <button
              type="button"
              onClick={exitSelectionMode}
              aria-label={t("cancelSelection")}
              title={t("cancelSelection")}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
  awaitingSince?: string;
  /** Resolved department for the badge — null when unrouted or unreadable. */
  department?: { name: string; color?: string | null } | null;
  /** Selection mode active — row clicks toggle selection instead of opening. */
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (conversationId: string) => void;
  /** Hover-checkbox entry: select this row and switch the list into selection mode. */
  onEnterSelection?: (conversationId: string) => void;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  t,
  awaitingSince,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onEnterSelection,
  department,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const group = conversation.group;
  const isGroup = Boolean(conversation.group_id || group);
  const displayName = isGroup
    ? group?.subject || "WhatsApp Group"
    : contact?.name || contact?.phone || t("unknown");
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    if (selectionMode) {
      onToggleSelect?.(conversation.id);
    } else {
      onSelect(conversation);
    }
  }, [selectionMode, onToggleSelect, onSelect, conversation]);

  const handleEnterSelection = useCallback(
    (e: React.MouseEvent) => {
      // The hover checkbox sits inside the row button — without this the
      // click would also open the chat.
      e.stopPropagation();
      e.preventDefault();
      onEnterSelection?.(conversation.id);
    },
    [onEnterSelection, conversation.id]
  );

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
      })
    : "";

  return (
    <button
      onClick={handleClick}
      className={cn(
        "group flex w-full items-start gap-3 px-3 py-3 text-left transition-colors hover:bg-muted/50",
        isActive && !selectionMode && "border-l-2 border-primary bg-muted/70",
        isSelected && "bg-primary/10"
      )}
    >
      {/* Avatar / selection checkbox. In selection mode the avatar is
          replaced by the check circle outright; otherwise an overlay
          fades in on hover as the entry point into selection mode
          (touch users get the dropdown menu entry instead). */}
      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center">
        {selectionMode ? (
          <span
            className={cn(
              "flex h-6 w-6 items-center justify-center rounded-full border-2 transition-colors",
              isSelected
                ? "border-primary bg-primary text-primary-foreground"
                : "border-muted-foreground/50 text-transparent"
            )}
          >
            <Check className="h-4 w-4" />
          </span>
        ) : (
          <>
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
              {contact?.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-10 w-10 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            {onEnterSelection && (
              <span
                role="checkbox"
                aria-checked={false}
                aria-label={t("selectChatsToExport")}
                tabIndex={-1}
                onClick={handleEnterSelection}
                className="absolute inset-0 hidden cursor-pointer items-center justify-center rounded-full bg-background/80 group-hover:flex"
              >
                <span className="h-5 w-5 rounded-full border-2 border-muted-foreground" />
              </span>
            )}
          </>
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{timeAgo}</span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">
            {conversation.last_message_text || t("noMessagesYet")}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {conversation.unread_count > 0 && (
              <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                {conversation.unread_count}
              </span>
            )}
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                STATUS_COLORS[conversation.status]
              )}
              title={conversation.status}
            />
          </div>
        </div>
        {department && (
          <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: department.color ?? "#64748b" }}
            />
            <span className="truncate">{department.name}</span>
          </p>
        )}
        {awaitingSince && <p className="mt-1 text-[11px] text-amber-400">No reply · {formatDistanceToNow(new Date(awaitingSince))}</p>}
      </div>
    </button>
  );
}
