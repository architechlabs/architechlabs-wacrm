"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  CloudUpload,
  ExternalLink,
  Loader2,
  RefreshCw,
  Unlink,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SettingsPanelHead } from "./settings-panel-head";

interface DriveStatus {
  configured: boolean;
  destination: {
    status: string;
    account_email: string | null;
    folder_id: string | null;
    folder_name: string | null;
    folder_url: string | null;
    last_error: string | null;
    last_export_at: string | null;
    updated_at: string | null;
  } | null;
  pending: number;
  failed: number;
}

/**
 * Recording storage — connect the organization's own Google Drive so every
 * saved call recording is mirrored into a "WhatsApp Call Recordings" folder.
 * The CRM keeps its copy for in-app playback.
 */
export function RecordingStorageSettings() {
  const t = useTranslations("Settings.recordingStorage");
  const searchParams = useSearchParams();
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/integrations/google-drive", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error();
      setStatus((await res.json()) as DriveStatus);
    } catch {
      toast.error(t("loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Result of the OAuth round-trip lands here as ?googleDrive=connected|error.
  useEffect(() => {
    const result = searchParams.get("googleDrive");
    if (result === "connected") toast.success(t("connectedToast"));
    else if (result === "error") {
      toast.error(searchParams.get("googleDriveError") || t("connectFailed"));
    }
  }, [searchParams, t]);

  async function disconnect() {
    if (
      !window.confirm(
        t("disconnectConfirm")
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/integrations/google-drive", {
        method: "DELETE",
      });
      if (!res.ok) throw new Error();
      toast.success(t("disconnectedToast"));
      await load();
    } catch {
      toast.error(t("disconnectFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function exportExisting() {
    setBusy(true);
    try {
      const res = await fetch("/api/integrations/google-drive/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = (await res.json().catch(() => ({}))) as {
        queued?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(body.error || t("exportFailed"));
      toast.success(t("exportQueued", { count: body.queued ?? 0 }));
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("exportFailed"));
    } finally {
      setBusy(false);
    }
  }

  const destination = status?.destination ?? null;
  const connected = destination?.status === "connected";
  const errored = destination?.status === "error";

  return (
    <section className="max-w-2xl animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />
      <Card>
        <CardHeader>
          <CardTitle className="text-foreground flex items-center gap-2">
            <CloudUpload className="text-primary h-4 w-4" />
            {t("googleDriveTitle")}
          </CardTitle>
          <CardDescription>{t("googleDriveDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="text-primary h-5 w-5 animate-spin" />
            </div>
          ) : !status?.configured ? (
            <p className="text-muted-foreground text-sm">
              {t("notConfigured")}
            </p>
          ) : destination ? (
            <>
              <div className="border-border bg-muted/40 space-y-1.5 rounded-md border px-3 py-2.5 text-sm">
                <p className="flex items-center gap-2">
                  <span
                    className={
                      connected
                        ? "h-2 w-2 rounded-full bg-emerald-500"
                        : "h-2 w-2 rounded-full bg-red-500"
                    }
                  />
                  <span className="font-medium">
                    {connected
                      ? t("statusConnected")
                      : errored
                        ? t("statusError")
                        : t("statusDisabled")}
                  </span>
                  {destination.account_email && (
                    <span className="text-muted-foreground">
                      · {destination.account_email}
                    </span>
                  )}
                </p>
                {destination.folder_url && (
                  <p className="flex items-center gap-1.5 text-xs">
                    <a
                      href={destination.folder_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary inline-flex items-center gap-1 hover:underline"
                    >
                      {destination.folder_name || t("folderFallback")}
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </p>
                )}
                {destination.last_error && (
                  <p className="text-xs text-red-500">
                    {destination.last_error}
                  </p>
                )}
                {(status.pending > 0 || status.failed > 0) && (
                  <p className="text-muted-foreground text-xs">
                    {t("counts", {
                      pending: status.pending,
                      failed: status.failed,
                    })}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || !connected}
                  onClick={() => void exportExisting()}
                >
                  {busy ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1.5 h-4 w-4" />
                  )}
                  {t("exportExisting")}
                </Button>
                {errored && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                      window.location.href =
                        "/api/integrations/google-drive/connect";
                    }}
                  >
                    {t("reconnect")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void disconnect()}
                >
                  <Unlink className="mr-1.5 h-4 w-4" />
                  {t("disconnect")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-muted-foreground text-sm">
                {t("notConnectedHint")}
              </p>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => {
                  window.location.href =
                    "/api/integrations/google-drive/connect";
                }}
              >
                <CloudUpload className="mr-1.5 h-4 w-4" />
                {t("connect")}
              </Button>
            </>
          )}
          <p className="text-muted-foreground text-xs">{t("keepCopyNote")}</p>
        </CardContent>
      </Card>
    </section>
  );
}
