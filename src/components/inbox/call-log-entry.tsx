"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { PhoneIncoming, PhoneOutgoing, PhoneMissed, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { usePermission } from "@/hooks/use-permission";
import { RecordingPlayer } from "@/components/recordings/recording-player";
import type { VoiceCall } from "@/types";
import {
  callLogState,
  callStateLabelKey,
  callDurationSeconds,
  formatCallDuration,
  isNegativeCallState,
} from "@/lib/inbox/call-timeline";
import { cn } from "@/lib/utils";

interface CallLogEntryProps {
  call: VoiceCall;
  /** Display name of the agent who placed or answered the call, if known. */
  agentName?: string | null;
  /**
   * Department the call was routed to, resolved by the caller from the
   * RLS-scoped departments list. Null/undefined either means the call has
   * no department or the viewer can't read it — either way the chip just
   * doesn't render.
   */
  department?: { name: string; color?: string | null } | null;
}

/**
 * WhatsApp-style voice call entry in the conversation timeline. Live rows
 * (ringing/ongoing) re-render through the realtime subscription on
 * voice_calls; a per-second ticker keeps the elapsed time moving while
 * the call is live.
 */
export function CallLogEntry({ call, agentName, department }: CallLogEntryProps) {
  const t = useTranslations("Inbox.callLog");
  const canListenRecordings = usePermission("calls.recordings");
  const hasRecording = canListenRecordings && Boolean(call.recording_path);
  // Ticking clock for the live elapsed readout. The lazy initializer is
  // the one place Date.now() is allowed during render; after that only
  // the interval callback writes it. Terminal calls never tick because
  // their duration comes from answered_at/ended_at instead.
  const [now, setNow] = useState<number>(() => Date.now());
  const state = callLogState(call, now);
  const negative = isNegativeCallState(state);
  const duration = callDurationSeconds(call);
  const live = state === "ringing" || state === "ongoing" || state === "connecting";

  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [live]);

  const labelKey = callStateLabelKey(call, now);

  // WhatsApp-style sides: outgoing calls sit on the right like outgoing
  // message bubbles, incoming calls on the left like incoming ones.
  const isOutbound = call.direction === "outbound";

  const Icon = negative
    ? PhoneMissed
    : call.direction === "inbound"
      ? PhoneIncoming
      : PhoneOutgoing;

  // Live elapsed: from answer while ongoing, from creation while still
  // ringing/connecting — same mental model as WhatsApp's in-call timer.
  let liveElapsed: number | null = null;
  if (live) {
    const start = state === "ongoing" && call.answered_at ? call.answered_at : call.created_at;
    liveElapsed = Math.max(0, Math.floor((now - new Date(start).getTime()) / 1000));
  }

  return (
    <div
      className={cn("flex w-full", isOutbound ? "justify-end" : "justify-start")}
      data-call-id={call.id}
    >
      <div
        className={cn(
          "flex flex-col gap-1.5 rounded-xl border bg-card/80 px-3 py-1.5 shadow-sm",
          isOutbound ? "rounded-br-md" : "rounded-bl-md",
          negative && "border-red-200 dark:border-red-900/50",
        )}
      >
        <div className="flex items-center gap-2.5">
          <span
            className={cn(
              "flex h-7 w-7 items-center justify-center rounded-full",
              negative
                ? "bg-red-100 text-red-600 dark:bg-red-950/60 dark:text-red-400"
                : "bg-emerald-100 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400",
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
          <div className="flex flex-col">
            <span
              className={cn(
                "text-xs font-medium",
                negative && "text-red-600 dark:text-red-400",
              )}
            >
              {t(labelKey)}
            </span>
            <span className="text-[10px] text-muted-foreground">
              {[
                liveElapsed !== null
                  ? formatCallDuration(liveElapsed)
                  : duration !== null
                    ? formatCallDuration(duration)
                    : null,
                agentName ? t("byAgent", { name: agentName }) : null,
                // Which of our phone numbers carried the call.
                call.phone_line_id
                  ? isOutbound
                    ? call.from_number
                    : call.to_number
                  : null,
                format(new Date(call.created_at), "HH:mm"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        </div>
        {(department || call.deeplink_payload) && (
          <div className="flex items-center gap-1.5">
            {department ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: department.color ?? "#64748b" }}
                />
                {department.name}
              </span>
            ) : call.deeplink_payload ? (
              <span className="inline-flex items-center rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {t("via", { source: call.deeplink_payload })}
              </span>
            ) : null}
          </div>
        )}
        {hasRecording && (
          <div className="flex items-center gap-1.5">
            <RecordingPlayer
              src={`/api/whatsapp/calls/${call.id}/recording`}
              durationSeconds={call.recording_duration_seconds}
              ariaLabel={t("recording")}
              compact
              className="w-56 max-w-full"
            />
            {call.export_url && (
              <a
                href={call.export_url}
                target="_blank"
                rel="noreferrer"
                title={t("openInDrive")}
                aria-label={t("openInDrive")}
                className="text-muted-foreground hover:text-foreground inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
