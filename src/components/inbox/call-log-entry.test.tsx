import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { CallLogEntry } from "./call-log-entry";
import type { VoiceCall } from "@/types";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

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
