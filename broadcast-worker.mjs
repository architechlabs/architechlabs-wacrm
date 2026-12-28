import openNextWorker from './.open-next/worker.js';
import { processBroadcastQueue, sweepBroadcastQueue } from './src/lib/whatsapp/broadcast-queue-worker.ts';
import { processRecordingExportQueue, sweepPendingRecordingExports } from './src/lib/recordings/export-queue-worker.ts';
import { reconcileVoiceRoutes } from './src/lib/simson/reconcile-voice-routes.ts';
import { sweepVoiceCallZombies } from './src/lib/simson/sweep-voice-calls.ts';
export { CallAudioRoom } from './src/lib/simson/call-audio-room.ts';
export { IncomingCallLine } from './src/lib/simson/incoming-call-line.ts';
export * from './.open-next/worker.js';

async function processQueues(batch, env) {
  if (batch.queue === 'architech-recording-exports') {
    return processRecordingExportQueue(batch, env);
  }
  return processBroadcastQueue(batch, env);
}

// Ping the automation/flow cron endpoints on every scheduled tick.
// Both are plain HTTP routes inside the Next.js app; the worker is its
// own pinger so no external scheduler is needed. The shared secret
// (AUTOMATION_CRON_SECRET worker secret) authenticates the calls.
async function pingAutomationCrons(env) {
  const secret = env.AUTOMATION_CRON_SECRET;
  if (!secret) {
    console.warn('[cron] AUTOMATION_CRON_SECRET not set — skipping automation/flow sweeps');
    return;
  }
  for (const path of ['/api/automations/cron', '/api/flows/cron']) {
    try {
      const res = await fetch(`https://whatsapp.architechlabs.in${path}`, {
        headers: { 'x-cron-secret': secret },
      });
      // Heartbeat log on every tick: proves the sweep is alive in `wrangler
      // tail` and surfaces non-200s in one place.
      console.info(`[cron] ${path} -> ${res.status}`);
    } catch (err) {
      console.warn(`[cron] ${path} fetch failed`, err);
    }
  }
}

export default {
  ...openNextWorker,
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/ws/simson-media') {
      const runId = request.headers.get('X-Simson-Run');
      if (runId) {
        const id = env.CALL_AUDIO_ROOM.idFromName(runId);
        return env.CALL_AUDIO_ROOM.get(id).fetch(request);
      }
      const mediaRoute = request.headers.get('X-Simson-Media-Route');
      if (!mediaRoute) {
        return new Response('Missing media route', { status: 400 });
      }
      const id = env.INCOMING_CALL_LINE.idFromName(mediaRoute);
      return env.INCOMING_CALL_LINE.get(id).fetch(request);
    }
    if (url.pathname === '/ws/agent-listen') {
      const lineKey = url.searchParams.get('lineKey');
      if (!lineKey) {
        return new Response('Missing line key', { status: 400 });
      }
      const id = env.INCOMING_CALL_LINE.idFromName(lineKey);
      return env.INCOMING_CALL_LINE.get(id).fetch(request);
    }
    if (url.pathname === '/ws/agent-call') {
      const roomKey = url.searchParams.get('roomKey') || url.searchParams.get('runId');
      if (!roomKey) {
        return new Response('Missing room key', { status: 400 });
      }
      const id = env.CALL_AUDIO_ROOM.idFromName(roomKey);
      return env.CALL_AUDIO_ROOM.get(id).fetch(request);
    }
    return openNextWorker.fetch(request, env, ctx);
  },
  queue: processQueues,
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(sweepBroadcastQueue(env));
    ctx.waitUntil(reconcileVoiceRoutes(env).then(result => {
      if (result && (result.linked || result.failed)) console.info('[voice-route-sync]', result);
    }).catch(() => console.warn('[voice-route-sync] Retry on next sweep')));
    // Independent of the broadcast sweep — a failure in one must not skip
    // the other. Zombie reaping is best-effort; the cron runs every 2 min.
    ctx.waitUntil(
      sweepVoiceCallZombies(env).catch((err) =>
        console.warn('[voice-call-sweep]', err)
      )
    );
    // Re-enqueue recordings stuck in `pending` (missed queue send).
    ctx.waitUntil(
      sweepPendingRecordingExports(env).catch((err) =>
        console.warn('[recording-export-sweep]', err)
      )
    );
    // Drain automation wait-step executions and sweep stale flow runs.
    // Independent of everything above — a failure here must not skip
    // anything, and vice versa.
    ctx.waitUntil(
      pingAutomationCrons(env).catch((err) =>
        console.warn('[cron] sweep failed', err)
      )
    );
  },
};
