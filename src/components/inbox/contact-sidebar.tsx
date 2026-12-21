"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePermission } from "@/hooks/use-permission";
import { useWhatsAppNumber } from "@/hooks/use-whatsapp-number";
import { useVoiceCallContext } from "@/contexts/voice-call-context";
import { cn } from "@/lib/utils";
import type { Contact, Conversation, Deal, ContactNote, Tag, VoiceCall } from "@/types";
import {
  Phone,
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  Mail,
  Copy,
  Check,
  User,
  Tag as TagIcon,
  DollarSign,
  StickyNote,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format } from "date-fns";
import { useTranslations } from "next-intl";
import {
  callLogState,
  callStateLabelKey,
  callDurationSeconds,
  formatCallDuration,
  isNegativeCallState,
} from "@/lib/inbox/call-timeline";

interface ContactSidebarProps {
  contact: Contact | null;
  /** Active conversation — needed so the redial button can dial on the
      correct line. Redial is hidden when absent. */
  conversation?: Conversation | null;
}

type SidebarDeal = Pick<Deal, "id" | "title" | "value" | "currency"> & {
  stage?: Pick<NonNullable<Deal["stage"]>, "name" | "color"> | null;
};
type SidebarNote = Pick<ContactNote, "id" | "note_text" | "created_at">;
type SidebarTag = Pick<Tag, "id" | "name" | "color"> & {
  contact_tag_id: string;
};

export function ContactSidebar({ contact, conversation }: ContactSidebarProps) {
  const tSidebar = useTranslations("Inbox.sidebar");
  const tThread = useTranslations("Inbox.messageThread");
  const tCalls = useTranslations("Inbox.callLog");

  const { accountId } = useAuth();
  const canMakeCalls = usePermission("calls.make");
  const { selectedId: selectedWhatsappConfigId } = useWhatsAppNumber();
  const { activeCall, startCall } = useVoiceCallContext();
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<SidebarDeal[]>([]);
  const [notes, setNotes] = useState<SidebarNote[]>([]);
  const [tags, setTags] = useState<SidebarTag[]>([]);
  const [calls, setCalls] = useState<VoiceCall[]>([]);
  // Render-time snapshot for zombie detection in callLogState —
  // lazy useState is the render-safe way to read Date.now().
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [newNote, setNewNote] = useState("");
  const [addingNote, setAddingNote] = useState(false);

  const fetchContactData = useCallback(async () => {
    if (!contact) return;
    setNowMs(Date.now());

    const supabase = createClient();

    // Fetch deals, notes, tags and recent calls in parallel
    const [dealsRes, notesRes, tagsRes, callsRes] = await Promise.all([
      supabase
        .from("deals")
        .select("id, title, value, currency, stage:pipeline_stages(name, color)")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_notes")
        .select("id, note_text, created_at")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false }),
      supabase
        .from("contact_tags")
        .select("id, tags(id, name, color)")
        .eq("contact_id", contact.id),
      supabase
        .from("voice_calls")
        .select("*")
        .eq("contact_id", contact.id)
        .order("created_at", { ascending: false })
        .limit(10),
    ]);

    if (callsRes.data) setCalls(callsRes.data as VoiceCall[]);

    if (dealsRes.data) {
      setDeals(
        dealsRes.data.map((deal) => ({
          ...deal,
          stage: Array.isArray(deal.stage)
            ? (deal.stage[0] ?? null)
            : deal.stage,
        })) as SidebarDeal[],
      );
    }
    if (notesRes.data) setNotes(notesRes.data);
    if (tagsRes.data) {
      const mapped = tagsRes.data
        .filter((ct: Record<string, unknown>) => ct.tags)
        .map((ct: Record<string, unknown>) => ({
          ...(ct.tags as Pick<Tag, "id" | "name" | "color">),
          contact_tag_id: ct.id as string,
        }));
      setTags(mapped);
    }
  }, [contact]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchContactData();
  }, [fetchContactData]);

  const handleCopyPhone = useCallback(async () => {
    if (!contact?.phone) return;
    await navigator.clipboard.writeText(contact.phone);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  const handleAddNote = useCallback(async () => {
    if (!contact || !newNote.trim()) return;
    if (!accountId) return;
    setAddingNote(true);

    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;

    const { data, error } = await supabase
      .from("contact_notes")
      .insert({
        contact_id: contact.id,
        account_id: accountId,
        user_id: user?.id,
        note_text: newNote.trim(),
      })
      .select()
      .single();

    if (!error && data) {
      setNotes((prev) => [data, ...prev]);
      setNewNote("");
    }
    setAddingNote(false);
  }, [contact, newNote, accountId]);

  const callInProgress =
    activeCall &&
    activeCall.state !== "ended" &&
    activeCall.state !== "rejected" &&
    activeCall.state !== "cancelled";
  const canRedial =
    canMakeCalls &&
    !!contact?.phone &&
    !!conversation &&
    !conversation.group_id &&
    !callInProgress;

  const handleRedial = useCallback(() => {
    if (!contact?.phone || !conversation) return;
    void startCall({
      conversationId: conversation.id,
      whatsappConfigId:
        selectedWhatsappConfigId ?? conversation.whatsapp_config_id,
      contactName: contact.name || contact.phone,
      toNumber: contact.phone,
    });
  }, [contact, conversation, selectedWhatsappConfigId, startCall]);

  if (!contact) {
    return (
      <div className="flex h-full w-70 items-center justify-center border-l border-border bg-card">
        <p className="text-sm text-muted-foreground">{tThread("selectConversation")}</p>
      </div>
    );
  }

  const displayName = contact.name || contact.phone;
  const initials = displayName.charAt(0).toUpperCase();

  return (
    <div className="flex h-full w-70 flex-col border-l border-border bg-card">
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {/* Contact Info */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 text-sm font-semibold text-foreground">
              {displayName}
            </h3>
            {contact.company && (
              <p className="text-xs text-muted-foreground">{contact.company}</p>
            )}
          </div>

          {/* Phone */}
          <div className="mt-4 space-y-2">
            <button
              onClick={handleCopyPhone}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted"
            >
              <Phone className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 text-left">{contact.phone}</span>
              {copied ? (
                <Check className="h-3 w-3 text-primary" />
              ) : (
                <Copy className="h-3 w-3 text-muted-foreground" />
              )}
            </button>

            {contact.email && (
              <div className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted-foreground">
                <Mail className="h-4 w-4 text-muted-foreground" />
                <span className="truncate">{contact.email}</span>
              </div>
            )}
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Tags */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <TagIcon className="h-3 w-3" />
              {tSidebar("tags")}
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noTags")}</p>
              ) : (
                tags.map((tag) => (
                  <span
                    key={tag.contact_tag_id}
                    className="rounded-full px-2 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: `${tag.color}20`,
                      color: tag.color,
                    }}
                  >
                    {tag.name}
                  </span>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Active Deals */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <DollarSign className="h-3 w-3" />
              {tSidebar("deals")}
            </div>
            <div className="mt-2 space-y-2">
              {deals.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noDeals")}</p>
              ) : (
                deals.map((deal) => (
                  <div
                    key={deal.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {deal.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {deal.currency ?? "$"}
                        {deal.value.toLocaleString()}
                      </span>
                      {deal.stage && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: `${deal.stage.color}20`,
                            color: deal.stage.color,
                          }}
                        >
                          {deal.stage.name}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Notes */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <StickyNote className="h-3 w-3" />
              {tSidebar("notes")}
            </div>
            <div className="mt-2">
              <div className="flex gap-2">
                <textarea
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder={tSidebar("addNotePlaceholder")}
                  rows={2}
                  className="flex-1 resize-none rounded-lg border border-border bg-muted px-3 py-2 text-xs text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
                />
                <Button
                  size="sm"
                  className="h-auto bg-primary px-2 hover:bg-primary/90"
                  onClick={handleAddNote}
                  disabled={!newNote.trim() || addingNote}
                >
                  <Plus className="h-3 w-3" />
                </Button>
              </div>

              <div className="mt-2 space-y-2">
                {notes.map((note) => (
                  <div
                    key={note.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="whitespace-pre-wrap text-xs text-muted-foreground">
                      {note.note_text}
                    </p>
                    <p className="mt-1 text-[10px] text-muted-foreground">
                      {format(new Date(note.created_at), "MMM d, yyyy HH:mm")}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Calls */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <Phone className="h-3 w-3" />
              {tSidebar("calls")}
            </div>
            <div className="mt-2 space-y-1.5">
              {calls.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noCalls")}</p>
              ) : (
                calls.map((call) => {
                  const state = callLogState(call, nowMs);
                  const negative = isNegativeCallState(state);
                  const duration = callDurationSeconds(call);
                  const Icon = negative
                    ? PhoneMissed
                    : call.direction === "inbound"
                      ? PhoneIncoming
                      : PhoneOutgoing;
                  return (
                    <div
                      key={call.id}
                      className="flex items-center gap-2 rounded-lg bg-muted px-2.5 py-1.5"
                    >
                      <Icon
                        className={cn(
                          "h-3.5 w-3.5 shrink-0",
                          negative
                            ? "text-red-500"
                            : "text-emerald-600 dark:text-emerald-400",
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={cn(
                            "text-xs font-medium",
                            negative && "text-red-600 dark:text-red-400",
                          )}
                        >
                          {tCalls(callStateLabelKey(call, nowMs))}
                          {duration !== null && ` · ${formatCallDuration(duration)}`}
                        </p>
                        <p className="text-[10px] text-muted-foreground">
                          {format(new Date(call.created_at), "MMM d, HH:mm")}
                        </p>
                      </div>
                      {canRedial && (
                        <button
                          type="button"
                          onClick={handleRedial}
                          aria-label={tSidebar("redial")}
                          title={tSidebar("redial")}
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                        >
                          <PhoneOutgoing className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </ScrollArea>
    </div>
  );
}
