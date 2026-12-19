import { describe, it, expect } from "vitest";
import type { Message, VoiceCall } from "@/types";
import {
  mergeCallTimeline,
  groupTimelineByDate,
  callLogState,
  callStateLabelKey,
  callDurationSeconds,
  formatCallDuration,
  isNegativeCallState,
} from "./call-timeline";

function msg(id: string, created_at: string): Message {
  return {
    id,
    conversation_id: "conv-1",
    sender_type: "customer",
    content_type: "text",
    content_text: id,
    status: "delivered",
    created_at,
  } as Message;
}

function call(
  id: string,
  overrides: Partial<VoiceCall> = {},
): VoiceCall {
  return {
    id,
    direction: "outbound",
    state: "ended",
    from_number: "911111111111",
    to_number: "912222222222",
    started_at: overrides.created_at ?? "2024-01-01T10:00:00Z",
    created_at: "2024-01-01T10:00:00Z",
    ...overrides,
  };
}

const day = (d: Date) => d.toISOString().slice(0, 10);

describe("mergeCallTimeline", () => {
  it("interleaves messages and calls in ascending time order", () => {
    const items = mergeCallTimeline(
      [msg("m1", "2024-01-01T10:00:00Z"), msg("m3", "2024-01-01T12:00:00Z")],
      [call("c1", { created_at: "2024-01-01T11:00:00Z" })],
    );
    expect(items.map((i) => (i.kind === "message" ? i.message.id : i.call.id))).toEqual([
      "m1",
      "c1",
      "m3",
    ]);
  });

  it("orders the message before a call at the exact same timestamp", () => {
    const ts = "2024-01-01T10:00:00Z";
    const items = mergeCallTimeline([msg("m1", ts)], [call("c1", { created_at: ts })]);
    expect(items[0].kind).toBe("message");
    expect(items[1].kind).toBe("call");
  });

  it("handles empty inputs", () => {
    expect(mergeCallTimeline([], [])).toEqual([]);
    expect(mergeCallTimeline([msg("m1", "2024-01-01T10:00:00Z")], [])).toHaveLength(1);
    expect(mergeCallTimeline([], [call("c1")])).toHaveLength(1);
  });

  it("does not mutate the input arrays", () => {
    const messages = [msg("m1", "2024-01-01T12:00:00Z")];
    const calls = [call("c1", { created_at: "2024-01-01T10:00:00Z" })];
    mergeCallTimeline(messages, calls);
    expect(messages[0].id).toBe("m1");
    expect(calls[0].id).toBe("c1");
  });
});

describe("groupTimelineByDate", () => {
  it("buckets items by day and keeps order within each day", () => {
    const items = mergeCallTimeline(
      [
        msg("m1", "2024-01-01T10:00:00Z"),
        msg("m2", "2024-01-01T11:00:00Z"),
        msg("m3", "2024-01-02T09:00:00Z"),
      ],
      [call("c1", { created_at: "2024-01-01T10:30:00Z" })],
    );
    const groups = groupTimelineByDate(items, day);
    expect(groups).toHaveLength(2);
    // `date` is the first item's raw timestamp — the thread uses it as the
    // React key and formats it for the separator label.
    expect(day(new Date(groups[0].date))).toBe("2024-01-01");
    expect(groups[0].items.map((i) => (i.kind === "message" ? i.message.id : i.call.id))).toEqual([
      "m1",
      "c1",
      "m2",
    ]);
    expect(day(new Date(groups[1].date))).toBe("2024-01-02");
    expect(groups[1].items).toHaveLength(1);
  });
});

describe("callLogState", () => {
  const NOW = new Date("2024-01-01T12:00:00Z").getTime();

  it("classifies live states", () => {
    // Fresh rows (created one minute before NOW) — anything older would
    // trip the zombie guard rather than classify as live.
    const fresh = "2024-01-01T11:59:00Z";
    expect(callLogState(call("c", { state: "ringing", created_at: fresh }), NOW)).toBe("ringing");
    expect(callLogState(call("c", { state: "active", created_at: fresh }), NOW)).toBe("ongoing");
    expect(callLogState(call("c", { state: "queued", created_at: fresh }), NOW)).toBe("connecting");
    expect(callLogState(call("c", { state: "requesting", created_at: fresh }), NOW)).toBe("connecting");
  });

  it("renders zombie pre-answer rows as the unanswered outcome instead of ringing forever", () => {
    // Created over ten minutes before `now` — no legitimate call rings or
    // queues that long, so the browser/socket death that orphaned the row
    // must not produce an eternally ticking "Ringing…" entry.
    const created = "2024-01-01T11:45:00Z"; // 15 min before NOW
    expect(
      callLogState(call("c", { state: "ringing", created_at: created }), NOW),
    ).toBe("no_answer");
    expect(
      callLogState(call("c", { state: "ringing", direction: "inbound", created_at: created }), NOW),
    ).toBe("missed");
    expect(
      callLogState(call("c", { state: "queued", created_at: created }), NOW),
    ).toBe("no_answer");
    expect(
      callLogState(call("c", { state: "uncertain", created_at: created }), NOW),
    ).toBe("no_answer");
  });

  it("keeps fresh pre-answer rows live", () => {
    const created = "2024-01-01T11:58:00Z"; // 2 min before NOW
    expect(
      callLogState(call("c", { state: "ringing", created_at: created }), NOW),
    ).toBe("ringing");
    expect(
      callLogState(call("c", { state: "queued", created_at: created }), NOW),
    ).toBe("connecting");
  });

  it("never zombies an active call by age — connected calls can last hours", () => {
    const created = "2024-01-01T08:00:00Z"; // 4 h before NOW
    expect(
      callLogState(call("c", { state: "active", created_at: created }), NOW),
    ).toBe("ongoing");
  });

  it("completed when ended after answer", () => {
    expect(
      callLogState(call("c", { state: "ended", answered_at: "2024-01-01T10:00:10Z" })),
    ).toBe("completed");
  });

  it("missed for inbound unanswered, no_answer for outbound unanswered", () => {
    expect(callLogState(call("c", { state: "ended", direction: "inbound" }))).toBe("missed");
    expect(callLogState(call("c", { state: "ended", direction: "outbound" }))).toBe("no_answer");
  });

  it("failed takes precedence over missed/no_answer when a failure code exists", () => {
    expect(
      callLogState(call("c", { state: "ended", direction: "inbound", failure_code: "media_error" })),
    ).toBe("failed");
  });

  it("declined for rejected, cancelled for cancelled", () => {
    expect(callLogState(call("c", { state: "rejected" }))).toBe("declined");
    expect(callLogState(call("c", { state: "cancelled" }))).toBe("cancelled");
  });

  it("rejected after answer still reads completed, never blank", () => {
    expect(
      callLogState(call("c", { state: "rejected", answered_at: "2024-01-01T10:00:10Z" })),
    ).toBe("completed");
  });
});

describe("callStateLabelKey", () => {
  const NOW = new Date("2024-01-01T12:00:00Z").getTime();

  it("labels completed calls by direction", () => {
    const base = { state: "ended" as const, answered_at: "2024-01-01T10:00:10Z" };
    expect(callStateLabelKey(call("c", { ...base, direction: "inbound" }), NOW)).toBe("incomingCall");
    expect(callStateLabelKey(call("c", { ...base, direction: "outbound" }), NOW)).toBe("outgoingCall");
  });

  it("passes through non-completed states", () => {
    const fresh = "2024-01-01T11:59:00Z";
    expect(callStateLabelKey(call("c", { state: "ringing", created_at: fresh }), NOW)).toBe("ringing");
    expect(callStateLabelKey(call("c", { state: "rejected" }), NOW)).toBe("declined");
  });
});

describe("callDurationSeconds / formatCallDuration", () => {
  it("computes whole seconds between answer and end", () => {
    expect(
      callDurationSeconds(
        call("c", {
          answered_at: "2024-01-01T10:00:00Z",
          ended_at: "2024-01-01T10:03:42Z",
        }),
      ),
    ).toBe(222);
  });

  it("returns null when never answered or never ended", () => {
    expect(callDurationSeconds(call("c", {}))).toBeNull();
    expect(callDurationSeconds(call("c", { answered_at: "2024-01-01T10:00:00Z" }))).toBeNull();
  });

  it("returns null for inverted timestamps", () => {
    expect(
      callDurationSeconds(
        call("c", {
          answered_at: "2024-01-01T10:05:00Z",
          ended_at: "2024-01-01T10:00:00Z",
        }),
      ),
    ).toBeNull();
  });

  it("formats m:ss under an hour and h:mm:ss beyond it", () => {
    expect(formatCallDuration(222)).toBe("3:42");
    expect(formatCallDuration(5)).toBe("0:05");
    expect(formatCallDuration(600)).toBe("10:00");
    expect(formatCallDuration(3599)).toBe("59:59");
    expect(formatCallDuration(3600)).toBe("1:00:00");
    expect(formatCallDuration(3661)).toBe("1:01:01");
  });
});

describe("isNegativeCallState", () => {
  it("flags negative outcomes only", () => {
    for (const s of ["missed", "declined", "failed", "no_answer"] as const) {
      expect(isNegativeCallState(s)).toBe(true);
    }
    for (const s of ["connecting", "ringing", "ongoing", "completed", "cancelled"] as const) {
      expect(isNegativeCallState(s)).toBe(false);
    }
  });
});
