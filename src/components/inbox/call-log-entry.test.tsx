import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const permission = vi.hoisted(() => ({ canListen: true }));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock("@/hooks/use-permission", () => ({
  usePermission: () => permission.canListen,
}));

import { CallLogEntry } from "./call-log-entry";
import type { VoiceCall } from "@/types";

function voiceCall(overrides: Partial<VoiceCall> = {}): VoiceCall {
  return {
    id: "call-1",
    direction: "outbound",
    state: "ended",
    from_number: "+911111111111",
    to_number: "+912222222222",
    started_at: "2026-12-19T10:00:00Z",
    created_at: "2026-12-19T10:00:00Z",
    ...overrides,
  };
}

describe("call log entry alignment", () => {
  it("right-aligns outbound calls like outgoing message bubbles", () => {
    const html = renderToStaticMarkup(<CallLogEntry call={voiceCall()} />);
    expect(html).toContain("justify-end");
    expect(html).not.toContain("justify-start");
    expect(html).toContain("rounded-br-md");
  });

  it("left-aligns inbound calls like incoming message bubbles", () => {
    const html = renderToStaticMarkup(
      <CallLogEntry call={voiceCall({ direction: "inbound" })} />,
    );
    expect(html).toContain("justify-start");
    expect(html).not.toContain("justify-end");
    expect(html).toContain("rounded-bl-md");
  });

  it("keeps negative styling for an unanswered inbound (missed) call", () => {
    const html = renderToStaticMarkup(
      <CallLogEntry
        call={voiceCall({ direction: "inbound", state: "ended" })}
      />,
    );
    expect(html).toContain("missed");
    expect(html).toContain("border-red-200");
  });
});

describe("call log entry recording player", () => {
  it("renders the audio player when the call has a recording", () => {
    permission.canListen = true;
    const html = renderToStaticMarkup(
      <CallLogEntry
        call={voiceCall({ recording_path: "account-a/call-1.webm" })}
      />,
    );
    expect(html).toContain("<audio");
    expect(html).toContain("/api/whatsapp/calls/call-1/recording");
  });

  it("hides the player without the calls.recordings permission", () => {
    permission.canListen = false;
    const html = renderToStaticMarkup(
      <CallLogEntry
        call={voiceCall({ recording_path: "account-a/call-1.webm" })}
      />,
    );
    expect(html).not.toContain("<audio");
  });

  it("hides the player when the call has no recording", () => {
    permission.canListen = true;
    const html = renderToStaticMarkup(<CallLogEntry call={voiceCall()} />);
    expect(html).not.toContain("<audio");
  });
});
