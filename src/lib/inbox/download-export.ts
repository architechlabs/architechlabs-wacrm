'use client';

// ============================================================
// Client-side download helper for the chat export endpoint.
// Fetches /api/whatsapp/export, turns the response into a file
// download, and surfaces server error messages to the caller.
// Shared by the line-wide export button (conversation list) and
// the per-conversation export button (message thread) so both
// behave identically.
// ============================================================

export interface DownloadChatExportOptions {
  /** Line-wide export — every visible conversation on this line. */
  configId?: string;
  /** Single-conversation export. Mutually exclusive with configId. */
  conversationId?: string;
}

function filenameFromDisposition(disposition: string | null): string | null {
  if (!disposition) return null;
  const match = disposition.match(/filename="?([^";]+)"?/);
  return match?.[1] ?? null;
}

/**
 * Download the export as a .zip archive.
 * Throws an Error with the server's message on failure — callers
 * decide how to surface it (both use toast.error today).
 */
export async function downloadChatExport(options: DownloadChatExportOptions): Promise<void> {
  const params = new URLSearchParams();
  if (options.configId) params.set('config_id', options.configId);
  if (options.conversationId) params.set('conversation_id', options.conversationId);
  // Render timestamps in the user's own timezone — the server has no
  // way to know it otherwise. Invalid values fall back to UTC server-side.
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) params.set('tz', tz);
  } catch {
    // Intl unavailable or restricted — server falls back to UTC.
  }

  const res = await fetch(`/api/whatsapp/export?${params.toString()}`);
  if (!res.ok) {
    let reason = `Export failed (HTTP ${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) reason = body.error;
    } catch {
      // Non-JSON error body — keep the HTTP-based reason.
    }
    throw new Error(reason);
  }

  const blob = await res.blob();
  const filename =
    filenameFromDisposition(res.headers.get('Content-Disposition')) ?? 'chat-export.zip';

  const objectUrl = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Revoke on the next tick — revoking synchronously can beat the
    // browser's download handoff in some engines.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}
