import openNextWorker from './.open-next/worker.js';
import { processBroadcastQueue, sweepBroadcastQueue } from './src/lib/whatsapp/broadcast-queue-worker.ts';
export { CallAudioRoom } from './src/lib/simson/call-audio-room.ts';
export * from './.open-next/worker.js';

export default {
  ...openNextWorker,
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/ws/simson-media' || url.pathname === '/ws/agent-call') {
      const roomKey =
        url.pathname === '/ws/simson-media'
          ? request.headers.get('X-Simson-Run') || request.headers.get('X-Simson-Media-Session')
          : url.searchParams.get('roomKey') || url.searchParams.get('runId');
      if (!roomKey) {
        return new Response('Missing room key', { status: 400 });
      }
      const id = env.CALL_AUDIO_ROOM.idFromName(roomKey);
      return env.CALL_AUDIO_ROOM.get(id).fetch(request);
    }
    return openNextWorker.fetch(request, env, ctx);
  },
  queue: processBroadcastQueue,
  scheduled(_controller, env, ctx) { ctx.waitUntil(sweepBroadcastQueue(env)); },
};
