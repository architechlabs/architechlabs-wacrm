import openNextWorker from './.open-next/worker.js';
import { processBroadcastQueue, sweepBroadcastQueue } from './src/lib/whatsapp/broadcast-queue-worker.ts';
export { CallAudioRoom } from './src/lib/simson/call-audio-room.ts';
export * from './.open-next/worker.js';

export default {
  ...openNextWorker,
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/ws/simson-media' || url.pathname === '/ws/agent-call') {
      const runId =
        url.pathname === '/ws/simson-media'
          ? request.headers.get('X-Simson-Run')
          : url.searchParams.get('runId');
      if (!runId) {
        return new Response('Missing run ID', { status: 400 });
      }
      const id = env.CALL_AUDIO_ROOM.idFromName(runId);
      return env.CALL_AUDIO_ROOM.get(id).fetch(request);
    }
    return openNextWorker.fetch(request, env, ctx);
  },
  queue: processBroadcastQueue,
  scheduled(_controller, env, ctx) { ctx.waitUntil(sweepBroadcastQueue(env)); },
};
