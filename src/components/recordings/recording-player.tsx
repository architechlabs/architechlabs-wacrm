"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Loader2, Pause, Play, Volume2, VolumeX } from "lucide-react";

import { formatCallDuration } from "@/lib/inbox/call-timeline";
import { cn } from "@/lib/utils";

// Only one recording plays at a time across the whole page.
let activeAudio: HTMLAudioElement | null = null;

const SPEEDS = [1, 1.5, 2] as const;

interface RecordingPlayerProps {
  src: string;
  /** Known duration from the database — shown until the audio metadata loads. */
  durationSeconds?: number | null;
  /** Compact variant for the inbox call-log entry (no speed / mute buttons). */
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function RecordingPlayer({
  src,
  durationSeconds,
  compact = false,
  className,
  ariaLabel = "Call recording",
}: RecordingPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [current, setCurrent] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const [dragging, setDragging] = useState(false);

  const speed = SPEEDS[speedIndex];
  const fallbackDuration =
    durationSeconds && durationSeconds > 0 ? durationSeconds : 0;
  const total = mediaDuration > 0 ? mediaDuration : fallbackDuration;
  const pct = total > 0 ? Math.min(100, Math.max(0, (current / total) * 100)) : 0;

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speed;
  }, [speed]);

  useEffect(
    () => () => {
      const audio = audioRef.current;
      if (audio && activeAudio === audio) activeAudio = null;
    },
    []
  );

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || failed) return;
    if (audio.paused) {
      if (activeAudio && activeAudio !== audio) activeAudio.pause();
      activeAudio = audio;
      setLoading(true);
      void audio.play().catch(() => {
        setLoading(false);
        setPlaying(false);
      });
    } else {
      audio.pause();
    }
  }, [failed]);

  const seekToRatio = useCallback(
    (ratio: number) => {
      const audio = audioRef.current;
      if (!audio || total <= 0) return;
      const next = Math.min(Math.max(ratio, 0), 1) * total;
      audio.currentTime = next;
      setCurrent(next);
    },
    [total]
  );

  const seekFromPointer = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      seekToRatio((clientX - rect.left) / rect.width);
    },
    [seekToRatio]
  );

  const onTrackPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      draggingRef.current = true;
      setDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
      seekFromPointer(event.clientX);
    },
    [seekFromPointer]
  );

  const onTrackPointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return;
      seekFromPointer(event.clientX);
    },
    [seekFromPointer]
  );

  const onTrackPointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
  }, []);

  const onTrackKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const step = total > 0 ? Math.max(1, total * 0.05) : 5;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        seekToRatio((current - step) / (total || 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        seekToRatio((current + step) / (total || 1));
      } else if (event.key === "Home") {
        event.preventDefault();
        seekToRatio(0);
      } else if (event.key === "End") {
        event.preventDefault();
        seekToRatio(1);
      } else if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        toggle();
      }
    },
    [current, seekToRatio, toggle, total]
  );

  if (failed) {
    return (
      <p className="text-muted-foreground text-xs italic">
        Could not play this recording.
      </p>
    );
  }

  return (
    <div
      className={cn(
        "border-border bg-muted/50 flex items-center gap-2.5 rounded-full border",
        compact ? "h-8 pr-3 pl-1.5" : "h-11 pr-3 pl-1.5",
        className
      )}
    >
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pause recording" : "Play recording"}
        title={playing ? "Pause" : "Play"}
        className={cn(
          "bg-primary text-primary-foreground hover:bg-primary/90 flex shrink-0 items-center justify-center rounded-full transition-colors",
          compact ? "h-6 w-6" : "h-8 w-8"
        )}
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : playing ? (
          <Pause className="h-3.5 w-3.5" />
        ) : (
          <Play className="ml-0.5 h-3.5 w-3.5" />
        )}
      </button>

      <span
        className={cn(
          "text-muted-foreground w-9 shrink-0 text-right text-[11px] tabular-nums",
          compact && "w-8 text-[10px]"
        )}
      >
        {formatCallDuration(Math.floor(current))}
      </span>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Seek recording"
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(current)}
        onPointerDown={onTrackPointerDown}
        onPointerMove={onTrackPointerMove}
        onPointerUp={onTrackPointerUp}
        onPointerCancel={onTrackPointerUp}
        onKeyDown={onTrackKeyDown}
        className="group relative h-5 flex-1 cursor-pointer touch-none outline-none"
      >
        <div className="bg-border absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full" />
        <div
          className="bg-primary absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-full"
          style={{ width: `${pct}%` }}
        />
        <div
          className={cn(
            "bg-primary absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full shadow transition-opacity",
            "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
            (playing || dragging) && "opacity-100"
          )}
          style={{ left: `${pct}%` }}
        />
      </div>

      <span
        className={cn(
          "text-muted-foreground w-9 shrink-0 text-[11px] tabular-nums",
          compact && "w-8 text-[10px]"
        )}
      >
        {total > 0 ? formatCallDuration(Math.floor(total)) : "--:--"}
      </span>

      {!compact && (
        <>
          <button
            type="button"
            onClick={() => setSpeedIndex((index) => (index + 1) % SPEEDS.length)}
            aria-label="Playback speed"
            title="Playback speed"
            className="text-muted-foreground hover:bg-muted hover:text-foreground w-9 shrink-0 rounded-md py-1 text-[11px] font-medium tabular-nums transition-colors"
          >
            {speed}x
          </button>
          <button
            type="button"
            onClick={() => {
              const audio = audioRef.current;
              if (!audio) return;
              audio.muted = !audio.muted;
              setMuted(audio.muted);
            }}
            aria-label={muted ? "Unmute recording" : "Mute recording"}
            title={muted ? "Unmute" : "Mute"}
            className="text-muted-foreground hover:bg-muted hover:text-foreground flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors"
          >
            {muted ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>
        </>
      )}

      <audio
        ref={audioRef}
        src={src}
        preload="none"
        aria-label={ariaLabel}
        onLoadedMetadata={(event) => {
          const value = event.currentTarget.duration;
          setMediaDuration(Number.isFinite(value) ? value : 0);
        }}
        onTimeUpdate={(event) => {
          if (!draggingRef.current) setCurrent(event.currentTarget.currentTime);
        }}
        onPlay={() => {
          setPlaying(true);
          setLoading(false);
        }}
        onPause={() => {
          setPlaying(false);
          setLoading(false);
        }}
        onWaiting={() => setLoading(true)}
        onPlaying={() => setLoading(false)}
        onEnded={() => {
          setPlaying(false);
          setLoading(false);
          setCurrent(0);
        }}
        onError={() => {
          setPlaying(false);
          setLoading(false);
          setFailed(true);
        }}
      />
    </div>
  );
}
