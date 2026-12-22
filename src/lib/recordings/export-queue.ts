import { getCloudflareContext } from '@opennextjs/cloudflare';

export interface RecordingExportJob {
  runId: string;
  accountId: string;
}

interface RecordingExportBindings {
  RECORDING_EXPORT_QUEUE?: {
    send: (body: RecordingExportJob) => Promise<void>;
  };
}

/**
 * Enqueue a Google Drive export job. Returns false when the queue binding
 * is unavailable (e.g. local `next dev`) — the row stays `pending` and the
 * worker sweep retries it later.
 */
export async function enqueueRecordingExport(
  job: RecordingExportJob
): Promise<boolean> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const queue = (env as unknown as RecordingExportBindings)
      .RECORDING_EXPORT_QUEUE;
    if (!queue) return false;
    await queue.send(job);
    return true;
  } catch {
    return false;
  }
}
