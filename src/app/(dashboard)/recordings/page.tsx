"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import {
  AudioLines,
  Download,
  ExternalLink,
  Loader2,
  PhoneIncoming,
  PhoneOutgoing,
  RefreshCw,
  RotateCw,
  Search,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { usePermission } from "@/hooks/use-permission";
import { useWhatsAppNumber } from "@/hooks/use-whatsapp-number";
import { formatCallDuration } from "@/lib/inbox/call-timeline";
import {
  agentUserId,
  contactName,
  filterRecordings,
  formatBytes,
  lineNumber,
  partyNumber,
  recordedAt,
  type RecordingRow,
} from "@/lib/recordings/recording-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RecordingPlayer } from "@/components/recordings/recording-player";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 50;

const RECORDING_SELECT =
  "id, direction, from_number, to_number, whatsapp_config_id, contact_id, " +
  "recorded_at, created_at, recording_path, recording_mime, " +
  "recording_size_bytes, recording_duration_seconds, " +
  "recorded_by_user_id, answered_by_user_id, initiated_by_user_id, " +
  "export_status, export_provider, export_url, " +
  "contacts(name, phone), whatsapp_config(display_phone_number)";

function recordingExt(mime: string | null): string {
  if (!mime) return "webm";
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mpeg")) return "mp3";
  if (mime.includes("wav")) return "wav";
  return "webm";
}

export default function RecordingsPage() {
  const t = useTranslations("Recordings");
  const { accountId } = useAuth();
  const { numbers } = useWhatsAppNumber();
  const [rows, setRows] = useState<RecordingRow[]>([]);
  const [agents, setAgents] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lineFilter, setLineFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [retrying, setRetrying] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const requestId = useRef(0);
  const canManageExport = usePermission("settings.manage");
  const canDelete = usePermission("calls.delete_recordings");

  const selectedLineId = lineFilter === "all" ? null : lineFilter;

  const retryExport = useCallback(
    async (runId: string) => {
      setRetrying(runId);
      try {
        const res = await fetch("/api/integrations/google-drive/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ run_id: runId }),
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(body.error || t("retryFailed"));
        toast.success(t("retryQueued"));
        setRows((prev) =>
          prev.map((row) =>
            row.id === runId ? { ...row, export_status: "pending" } : row
          )
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("retryFailed"));
      } finally {
        setRetrying(null);
      }
    },
    [t]
  );

  const load = useCallback(
    async (opts: { lineId: string | null; append: boolean; offset: number }) => {
      if (!accountId) return;
      const id = ++requestId.current;
      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      const supabase = createClient();
      let builder = supabase
        .from("voice_calls")
        .select(RECORDING_SELECT)
        .eq("account_id", accountId)
        .not("recording_path", "is", null)
        .order("recorded_at", { ascending: false, nullsFirst: false })
        .range(opts.offset, opts.offset + PAGE_SIZE - 1);
      if (opts.lineId) builder = builder.eq("whatsapp_config_id", opts.lineId);

      const { data, error: fetchErr } = await builder;
      if (id !== requestId.current) return;
      if (fetchErr) {
        setError(t("loadFailed"));
        setLoading(false);
        setLoadingMore(false);
        return;
      }
      const page = (data ?? []) as unknown as RecordingRow[];
      setRows((prev) => (opts.append ? [...prev, ...page] : page));
      setHasMore(page.length === PAGE_SIZE);
      setLoading(false);
      setLoadingMore(false);
    },
    [accountId, t]
  );

  useEffect(() => {
    if (!accountId) return;
    void load({ lineId: selectedLineId, append: false, offset: 0 });
  }, [accountId, selectedLineId, load]);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    const supabase = createClient();
    void supabase
      .from("profiles")
      .select("user_id, full_name")
      .then(({ data }) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const profile of (data ?? []) as Array<{
          user_id: string | null;
          full_name: string | null;
        }>) {
          if (profile.user_id && profile.full_name) {
            map[profile.user_id] = profile.full_name;
          }
        }
        setAgents(map);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const visible = useMemo(
    () => filterRecordings(rows, { lineId: selectedLineId, query }),
    [rows, selectedLineId, query]
  );

  const deleteRecording = useCallback(
    async (runId: string) => {
      if (!window.confirm(t("deleteConfirm"))) return;
      setDeleting(runId);
      try {
        const res = await fetch(`/api/whatsapp/calls/${runId}/recording`, {
          method: "DELETE",
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) throw new Error(body.error || t("deleteFailed"));
        toast.success(t("deleted"));
        setRows((prev) => prev.filter((row) => row.id !== runId));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("deleteFailed"));
      } finally {
        setDeleting(null);
      }
    },
    [t]
  );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <AudioLines className="text-primary h-5 w-5" />
            {t("title")}
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {t("description")}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() =>
            void load({ lineId: selectedLineId, append: false, offset: 0 })
          }
        >
          <RefreshCw
            className={cn("mr-1.5 h-4 w-4", loading && "animate-spin")}
          />
          {t("refresh")}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("searchPlaceholder")}
            className="border-border bg-muted pl-9"
          />
        </div>
        <select
          value={lineFilter}
          onChange={(event) => setLineFilter(event.target.value)}
          aria-label={t("lineFilterLabel")}
          className="border-border bg-muted text-foreground focus:border-primary/50 h-9 rounded-md border px-3 text-sm outline-none"
        >
          <option value="all">{t("allNumbers")}</option>
          {numbers.map((line) => (
            <option key={line.id} value={line.id}>
              {line.display_phone_number || line.verified_name || line.id}
            </option>
          ))}
        </select>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400"
        >
          {error}
        </p>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="text-primary h-6 w-6 animate-spin" />
        </div>
      ) : visible.length === 0 ? (
        <div className="border-border bg-card/60 flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-16 text-center">
          <AudioLines className="text-muted-foreground h-8 w-8" />
          <p className="text-sm font-medium">{t("empty")}</p>
          <p className="text-muted-foreground text-xs">{t("emptyHint")}</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {visible.map((row) => {
            const name = contactName(row);
            const number = partyNumber(row);
            const line = lineNumber(row);
            const agentId = agentUserId(row);
            const agent = agentId ? agents[agentId] : null;
            const duration = row.recording_duration_seconds;
            const size = formatBytes(row.recording_size_bytes);
            const when = recordedAt(row);
            const src = `/api/whatsapp/calls/${row.id}/recording`;
            const Icon =
              row.direction === "inbound" ? PhoneIncoming : PhoneOutgoing;
            return (
              <li
                key={row.id}
                className="border-border bg-card/80 rounded-lg border p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span
                      className={cn(
                        "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
                        row.direction === "inbound"
                          ? "bg-emerald-100 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400"
                          : "bg-primary/10 text-primary"
                      )}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {name ?? number}
                        {name && (
                          <span className="text-muted-foreground ml-2 text-xs font-normal">
                            {number}
                          </span>
                        )}
                      </p>
                      <p className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        <span>
                          {row.direction === "inbound"
                            ? t("incoming")
                            : t("outgoing")}
                        </span>
                        {line && (
                          <>
                            <span>·</span>
                            <span>
                              {t("lineLabel")}: {line}
                            </span>
                          </>
                        )}
                        {agent && (
                          <>
                            <span>·</span>
                            <span>{t("byAgent", { name: agent })}</span>
                          </>
                        )}
                        {when && (
                          <>
                            <span>·</span>
                            <span>
                              {format(new Date(when), "dd MMM yyyy, HH:mm")}
                            </span>
                          </>
                        )}
                        {duration != null && (
                          <>
                            <span>·</span>
                            <span>{formatCallDuration(duration)}</span>
                          </>
                        )}
                        {size && (
                          <>
                            <span>·</span>
                            <span>{size}</span>
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    {row.export_url ? (
                      <a
                        href={row.export_url}
                        target="_blank"
                        rel="noreferrer"
                        className="border-border text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t("openInDrive")}
                      </a>
                    ) : row.export_status === "pending" ? (
                      <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        {t("exporting")}
                      </span>
                    ) : row.export_status === "failed" ? (
                      <span className="inline-flex items-center gap-2 text-xs text-red-500">
                        {t("exportFailed")}
                        {canManageExport && (
                          <button
                            type="button"
                            disabled={retrying === row.id}
                            onClick={() => void retryExport(row.id)}
                            className="border-border text-foreground hover:bg-muted inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors disabled:opacity-50"
                          >
                            <RotateCw className="h-3 w-3" />
                            {t("retryExport")}
                          </button>
                        )}
                      </span>
                    ) : null}
                    <a
                      href={src}
                      download={`call-recording-${row.id.slice(0, 8)}.${recordingExt(row.recording_mime)}`}
                      className="border-border text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t("download")}
                    </a>
                    {canDelete && (
                      <button
                        type="button"
                        disabled={deleting === row.id}
                        onClick={() => void deleteRecording(row.id)}
                        className="border-border inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/30"
                      >
                        {deleting === row.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        {t("delete")}
                      </button>
                    )}
                  </div>
                </div>
                <RecordingPlayer
                  src={src}
                  durationSeconds={duration}
                  ariaLabel={t("recording")}
                  className="mt-3 max-w-xl"
                />
              </li>
            );
          })}
        </ul>
      )}

      {hasMore && !loading && (
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={loadingMore}
            onClick={() =>
              void load({
                lineId: selectedLineId,
                append: true,
                offset: rows.length,
              })
            }
          >
            {loadingMore && (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            )}
            {t("loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}
