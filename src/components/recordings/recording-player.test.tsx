import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { RecordingPlayer } from "./recording-player";

describe("RecordingPlayer", () => {
  it("renders a custom player with play button, seek slider and audio source", () => {
    const html = renderToStaticMarkup(
      <RecordingPlayer
        src="/api/whatsapp/calls/c1/recording"
        durationSeconds={42}
      />
    );
    expect(html).toContain("Play recording");
    expect(html).toContain('role="slider"');
    expect(html).toContain("/api/whatsapp/calls/c1/recording");
    expect(html).toContain("0:42");
    expect(html).toContain("1x");
    expect(html).not.toContain("controls");
  });

  it("hides speed and mute controls in compact mode", () => {
    const html = renderToStaticMarkup(
      <RecordingPlayer src="/x" compact durationSeconds={10} />
    );
    expect(html).toContain("Play recording");
    expect(html).not.toContain("Playback speed");
    expect(html).not.toContain("1x");
  });
});
