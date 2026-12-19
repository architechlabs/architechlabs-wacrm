import type { Message, VoiceCall } from "@/types";

/**
 * Call-log timeline helpers. Pure functions so the merge ordering and the
 * state classification can be unit-tested without rendering the thread.
 */

export type TimelineItem =
  | { kind: "message"; message: Message; created_at: string }
  | { kind: "call"; call: VoiceCall; created_at: string };

/**
 * Merge two already-ascending lists into one ascending timeline. Equal
 * timestamps keep the message first so a text sent in the same second as a
 * call event reads in a natural order.
 */
export function mergeCallTimeline(
  messages: readonly Message[],
  calls: readonly VoiceCall[],
): TimelineItem[] {
  const items: TimelineItem[] = [
    ...messages.map((message) => ({
      kind: "message" as const,
      message,
      created_at: message.created_at,
    })),
    ...calls.map((call) => ({
      kind: "call" as const,
      call,
      created_at: call.created_at,
    })),
  ];
  return items.sort((a, b) => {
    const delta =
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    if (delta !== 0) return delta;
    if (a.kind === b.kind) return 0;
    return a.kind === "message" ? -1 : 1;
  });
}

export interface TimelineGroup {
  date: string;
  items: TimelineItem[];
}

/** Same day-bucketing the message-only grouping used, generalized to items. */
export function groupTimelineByDate(
  items: readonly TimelineItem[],
  formatDay: (date: Date) => string,
): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  let currentDate = "";
  for (const item of items) {
    const day = formatDay(new Date(item.created_at));
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: item.created_at, items: [item] });
    } else {
      groups[groups.length - 1].items.push(item);
    }
  }
  return groups;
}

/** Voice-call lifecycle states that mean the row will never change again. */
export const TERMINAL_CALL_STATES = new Set([
  "ended",
  "rejected",
  "cancelled",
]);

/**
 * Rows in pre-answer states are written by the client/DO as the call
 * progresses — when the browser closes or a socket dies mid-attempt the
 * terminal write never happens and the row zombies. No legitimate call
 * rings or queues for ten minutes, so past that age the row is dead for
 * display purposes even if the sweeper cron hasn't reaped it yet.
 */
export const PRE_ANSWER_STALE_MS = 10 * 60 * 1000;

export type CallLogState =
  | "connecting"
  | "ringing"
  | "ongoing"
  | "completed"
  | "missed"
  | "no_answer"
  | "declined"
  | "cancelled"
  | "failed";

function unansweredOutcome(direction: VoiceCall["direction"]): CallLogState {
  return direction === "inbound" ? "missed" : "no_answer";
}

/**
 * Collapse the raw voice_calls row into one display state. Terminal rows
 * with a failure code and no answer are operational failures first and
 * foremost; after that, missed/declined semantics follow WhatsApp — an
 * inbound call that ends unanswered is "missed", an outbound one is
 * "no answer".
 */
export function callLogState(call: VoiceCall, nowMs = Date.now()): CallLogState {
  const answered = !!call.answered_at;
  if (!TERMINAL_CALL_STATES.has(call.state)) {
    // 'active' can legitimately last for hours, but queued/requesting/
    // ringing/uncertain cannot — render zombies as the unanswered outcome
    // instead of an eternally ringing entry with a runaway timer.
    if (call.state !== "active") {
      const age = nowMs - new Date(call.created_at).getTime();
      if (!answered && Number.isFinite(age) && age > PRE_ANSWER_STALE_MS) {
        return unansweredOutcome(call.direction);
      }
    }
    if (call.state === "ringing") return "ringing";
    if (call.state === "active") return "ongoing";
    return "connecting";
  }
  if (call.state === "ended" && answered) return "completed";
  if (!answered && call.failure_code) return "failed";
  // An answered call connected no matter how the terminal state was
  // recorded (rare races can mark it rejected/cancelled after answer) —
  // WhatsApp would show it as a completed call, never a negative outcome.
  if (answered) return "completed";
  if (call.state === "rejected") return "declined";
  if (call.state === "cancelled") return "cancelled";
  if (call.state === "ended") {
    return call.direction === "inbound" ? "missed" : "no_answer";
  }
  // Unknown future terminal state with no answer: never render blank.
  return "failed";
}

/** Connected-call duration in whole seconds, or null when never answered. */
export function callDurationSeconds(call: VoiceCall): number | null {
  if (!call.answered_at || !call.ended_at) return null;
  const ms =
    new Date(call.ended_at).getTime() - new Date(call.answered_at).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.round(ms / 1000);
}

export function formatCallDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** Whether this entry is a negative outcome — drives the red styling. */
export function isNegativeCallState(state: CallLogState): boolean {
  return (
    state === "missed" ||
    state === "declined" ||
    state === "failed" ||
    state === "no_answer"
  );
}

/**
 * Translation key inside the `Inbox.callLog` namespace for a call row.
 * Completed calls are labelled by direction ("Incoming/Outgoing voice
 * call") — WhatsApp never says "completed" out loud.
 */
export function callStateLabelKey(call: VoiceCall, nowMs = Date.now()): string {
  const state = callLogState(call, nowMs);
  if (state === "completed") {
    return call.direction === "inbound" ? "incomingCall" : "outgoingCall";
  }
  return state;
}
