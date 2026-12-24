# WhatsApp CRM Voice Calling — Technical Documentation

**Feature:** Browser-based two-way WhatsApp voice calling (inbound + outbound)
**Stack:** Next.js 16 (OpenNext) on Cloudflare Workers, Cloudflare Durable Objects, Supabase Postgres, Simson (Vipsy) WhatsApp voice bridge, Meta WhatsApp Business Calling API
**Production:** https://whatsapp.architechlabs.in — Worker `architech-wacrm`
**Document version:** 1.0 — December 2026

---

# 1. Feature Overview

The CRM lets agents make and receive real WhatsApp voice calls directly in the browser, with microphone and speaker, without any desk phone or softphone:

- **Outbound:** agent clicks the phone icon in any direct conversation; the customer's WhatsApp rings; two-way audio flows through the browser.
- **Inbound:** a WhatsApp user calls the business number; all online CRM agents authorized for that line see an incoming-call card within a fraction of a second; the first agent to accept takes the call. If nobody accepts within about 6 seconds, the call falls back to the physical office phones (1001/1007).
- **UI:** both incoming and active calls render as a WhatsApp-style floating, draggable dark call card with mute, hangup, duration timer, ringtone, and accept/decline actions.
- **Multi-line ready:** routing is keyed per WhatsApp line, so additional numbers can be onboarded by configuration only.

The feature is built on three external systems glued together by Cloudflare Durable Objects:

1. **Meta WhatsApp Business Calling API** — carries the actual customer call.
2. **Simson (Vipsy) voice node** (`s-pin.vipsy.in`) — SIP/PSTN-style voice server that bridges WhatsApp calls to WebSocket media streams and to office SIP phones.
3. **Supabase Postgres** — call history, line configuration, and access control (RLS).

# 2. High-Level Architecture

```
WhatsApp user (phone app)
        |  WhatsApp voice call
        v
Meta WhatsApp Business Platform
        |
        v
Simson voice node (s-pin.vipsy.in:15061)
  - SIP core, office phones 1001/1007
  - local media bridge (must be enabled)
        |  signed WebSocket, subprotocol simson.pcm.v1
        |  wss://whatsapp.architechlabs.in/ws/simson-media
        v
Cloudflare Worker  architech-wacrm  (broadcast-worker.mjs)
  |-- outbound: X-Simson-Run present ----> CallAudioRoom Durable Object
  |                                        (one per Simson run.id)
  |-- inbound:  X-Simson-Media-Route ----> IncomingCallLine Durable Object
                                           (one per inbound media route)
        |                                        ^
        |  /ws/agent-call (outbound)             |  /ws/agent-listen (persistent, per line)
        v                                        |
Browser CRM tab ------------------------------------------------
  mic capture -> PCM16 8 kHz 320-byte frames -> WebSocket -> Durable Object -> Simson
  Simson -> Durable Object -> WebSocket -> jitter-buffered playback -> speaker

Supabase Postgres (nthvtmzvmjiowvjgitmv)
  voice_calls          - call history / audit / outbound status polling
  whatsapp_config      - per-line config incl. simson_inbound_media_route_id
  RLS can_access_line  - which agents may see/answer which line
```

Key design rule: **Durable Objects are the only real-time coordination point. Supabase is history/audit for inbound and a status mirror for outbound — it is never in the latency-critical media path.**

# 3. Component Responsibilities

## 3.1 Simson voice node

- Terminates WhatsApp calls through Meta's Business Calling API.
- Rings office SIP phones (extensions 1001, 1007) through gateway dial code 1192.
- Bridges call media to the CRM over signed WebSockets when a "Live audio" route is configured.
- Requires the server-side **local media bridge** to be enabled; without it, API-started calls stay `queued` and no WebSocket is ever opened.
- Outbound dial syntax from SIP phones: `*802<number>` (unchanged by the CRM integration).

## 3.2 Cloudflare Worker `architech-wacrm`

`broadcast-worker.mjs` wraps the OpenNext server worker and intercepts three WebSocket paths before Next.js:

| Path                    | Routing key                              | Durable Object     |
| ----------------------- | ---------------------------------------- | ------------------ |
| `/ws/simson-media`      | `X-Simson-Run` header (outbound)         | `CallAudioRoom`    |
| `/ws/simson-media`      | `X-Simson-Media-Route` header (inbound)  | `IncomingCallLine` |
| `/ws/agent-call`        | `roomKey` query param (= Simson run.id)  | `CallAudioRoom`    |
| `/ws/agent-listen`      | `lineKey` query param (= media route id) | `IncomingCallLine` |

Everything else falls through to the normal Next.js app. Wrangler bindings (`wrangler.jsonc`):

```
CALL_AUDIO_ROOM     -> class CallAudioRoom      (migration v1_call_audio_room)
INCOMING_CALL_LINE  -> class IncomingCallLine   (migration v2_incoming_call_line)
```

The build prints a warning that the DO classes are "not exported" — this is a known cosmetic OpenNext-on-Windows warning; the exports are re-exported from TypeScript modules and work in production (verified live).

## 3.3 `CallAudioRoom` (outbound, one per call)

File: `src/lib/simson/call-audio-room.ts`

- Validates Simson's 5-part HMAC upgrade signature.
- Sends `{"type":"ready"}` once both authenticated sockets have joined. If Simson arrives first, the browser has four seconds to join.
- Accepts exactly one Simson socket and one agent socket; pipes every binary frame in both directions verbatim.
- Agent auth: short-lived HMAC token (`outbound:runId.userId.exp`) in query params.
- On either side closing, sends `stop`/closes the peer so the call cannot zombie.

## 3.4 `IncomingCallLine` (inbound, one per line)

File: `src/lib/simson/incoming-call-line.ts`

- Holds persistent browser listener sockets and inbound Simson media sockets for one WhatsApp line.
- Uses the **WebSocket Hibernation API** (`ctx.acceptWebSocket`, tags, `serializeAttachment`, `deserializeAttachment`) so idle listeners do not keep the object billable; `ping`/`pong` auto-response is registered for cheap keepalive.
- Rings all non-busy listeners the instant Simson connects, starts a 6-second decision timer, and implements first-agent-wins atomically in memory (the object is single-threaded, so no database race is possible).
- Writes `voice_calls` history asynchronously via the Supabase REST API with the service role key — never blocking media.

## 3.5 Browser client

- `src/contexts/voice-call-context.tsx` — opens and supervises persistent listener sockets, renders ring state globally across the dashboard.
- `src/hooks/use-voice-call.ts` — microphone capture, PCM resampling, playback scheduling, outbound call setup, inbound answer, mute, hangup.
- `src/components/inbox/draggable-call-card.tsx` — shared floating card with pointer-drag and viewport clamping.
- `src/components/inbox/active-call-bar.tsx` / `incoming-call-modal.tsx` — the two call cards.
- `src/components/inbox/voice-call-setup-banner.tsx` — microphone permission preflight.

## 3.6 Supabase

- `voice_calls` — one row per call (inbound id = Simson media session UUID; outbound id = CRM-generated UUID used as Simson idempotency key).
- `whatsapp_config.simson_inbound_media_route_id` — maps a CRM line to its Simson inbound media route.
- RLS policy uses `can_access_line(account_id, whatsapp_config_id)` so agents only ever see calls for lines they are granted.

# 4. Media Transport Protocol (`simson.pcm.v1`)

## 4.1 Audio framing

- Binary WebSocket messages only; no compression (`perMessageDeflate` off).
- **320 bytes per frame = 20 ms** of mono, 8 kHz, signed 16-bit little-endian PCM.
- Sender-side backpressure: skip sending when `bufferedAmount >= 960` (60 ms of audio).

## 4.2 Control messages (JSON text frames)

Simson-facing, sent by the CRM:

```
{"type":"ready"}   - media path is ready; outbound: both sockets joined, inbound: after winner's audio is up
{"type":"reject"}  - nobody can/will take the inbound call; Simson continues fallback routing
{"type":"stop"}    - tear down an established call
```

Browser-facing, Durable Object to listener (`IncomingCallLine`):

```
{"type":"listener_ready"}
{"type":"ringing","sessionId","lineKey","fromNumber"}
{"type":"answered_elsewhere","sessionId"}
{"type":"connected","sessionId"}
{"type":"ended","sessionId","reason"}
```

Browser-facing, listener to Durable Object:

```
{"type":"answer","sessionId"}    - only sent AFTER local audio is initialized
{"type":"decline","sessionId"}
{"type":"hangup","sessionId"}
```

Outbound agent socket (`CallAudioRoom`):

```
server -> browser {"type":"simson_connected"} / {"type":"simson_disconnected"}
browser -> server {"type":"stop"}
```

## 4.3 Upgrade signatures

All Simson media upgrades carry HMAC-SHA256 (hex) over dotted fields, keyed with the configured audio signing key:

```
outbound (5-part):  Timestamp.App.Media-Route.Media-Session.Run      skew limit 300 s
inbound  (4-part):  Timestamp.App.Media-Route.Media-Session          skew limit  60 s
```

Headers: `X-Simson-Timestamp`, `X-Simson-App`, `X-Simson-Media-Route`, `X-Simson-Media-Session`, `X-Simson-Run` (outbound only), `X-Simson-Signature`.

Important production note: the configured key is a 43-char base64url string encoding 32 random bytes. Simson's reference code decodes it before HMAC, but production evidence shows the node signs using the raw string bytes. `verifyInboundSimsonRequest` therefore accepts **either** the decoded-key HMAC or the raw-string-key HMAC. Do not "fix" this to one variant without re-testing against the live node.

The inbound object tracks recent session IDs and each outbound room accepts a single provider session. These replay guards are in memory and reset on object eviction.

# 5. Security Model

1. **Simson -> CRM**: HMAC signature + timestamp skew + exact subprotocol + UUID format + replay cache, as above.
2. **Browser -> CRM (outbound)**: `POST /api/whatsapp/calls` requires an authenticated session with `inbox.send` plus conversation/line access via RLS. The response contains a 5-minute HMAC `wsToken` over `outbound:runId.userId.expiry`; `CallAudioRoom` re-verifies it before upgrading.
3. **Browser -> CRM (inbound listeners)**: `GET /api/whatsapp/calls/listener-tokens` returns one token per line the user can access (RLS-filtered `whatsapp_config`), scoped to `lineKey.userId.expiry` (1 hour TTL, permissions rechecked every five minutes without disconnecting healthy calls). The media signing key itself is never exposed to browsers.
4. **History writes**: performed by the Durable Object with the service role key, server-side only.
5. **Reading history**: normal authenticated client access, constrained by `voice_calls` RLS (`can_access_line`).
6. **Secrets**: `SIMSON_MEDIA_SIGNING_KEY`, `SIMSON_API_TOKEN`, Supabase keys live in Worker secrets; deploys use `--keep-vars`, so redeploys never rotate or drop them. Token rotation procedure: `npm run setup:production`.

Known accepted edge: revoking a user's line access does not instantly kill an already-open listener socket. New/reconnecting sockets always require fresh authorization. Instant revocation can be added later by re-checking grants inside the object.

# 6. Database Schema

Migration `090_simson_voice_calls.sql` created `voice_calls`; migration `092_incoming_voice_calls.sql` extended it for inbound:

```
voice_calls
  id UUID PK                    outbound: CRM runId / inbound: Simson media session UUID
  account_id UUID NOT NULL
  whatsapp_config_id UUID NOT NULL
  conversation_id UUID NULL     (null for unknown inbound callers)
  contact_id UUID NULL
  initiated_by_user_id UUID NULL
  answered_by_user_id UUID NULL references auth.users(id)
  direction TEXT                'outbound' | 'inbound'
  from_number TEXT NOT NULL     ('Unknown' for inbound until caller-id correlation exists)
  to_number TEXT NOT NULL
  media_source TEXT NOT NULL
  simson_call_id TEXT NULL
  simson_media_session_id TEXT NULL
  simson_media_route_id TEXT NULL
  state TEXT                    queued|requesting|ringing|active|ended|rejected|cancelled|uncertain
  failure_code TEXT NULL
  started_at / answered_at / ended_at / created_at / updated_at

whatsapp_config
  simson_inbound_media_route_id UUID NULL   (media route UUID without the 'media:' prefix)
```

State semantics after the redesign:

- `ringing` inbound row is inserted asynchronously when Simson connects (best effort; media never waits for it).
- `active` is only written after the Durable Object has actually sent `ready` to Simson — the row can no longer go stale-active on timeout.
- Terminal cleanup (`ended` + `ended_at`) runs unconditionally on timeout, decline-all, hangup, or socket teardown, even if a browser was mid-answer.

# 7. Outbound Call Lifecycle

1. Agent clicks the phone icon in a direct conversation. In the **same click gesture** the browser creates and resumes an `AudioContext` (Chrome autoplay policy — creating it later after awaits leaves it suspended and silent), then `getUserMedia({echoCancellation, noiseSuppression, autoGainControl, channelCount: 1})`.
2. `POST /api/whatsapp/calls` with `conversation_id` (+ optional `whatsapp_config_id`):
   - Validates session, rate limit, conversation access, non-group, contact phone.
   - `resolveMediaSourceForNumber` asks Simson for the sender's `media:` source (currently `media:a1e2bc18-9d18-4be2-a34b-183f125423ea` on the pilot line).
   - Inserts `voice_calls` (state `queued`), then `POST /v1/developer/whatsapp/calls` with `Idempotency-Key = runId`.
   - Simson returns its own `run.id` and `call_id`. **The run.id is what Simson will send back as `X-Simson-Run` — this is not necessarily the CRM's idempotency UUID.**
   - Response: `{call, wsToken, userId, roomKey: run.id}`.
3. Browser opens `/ws/agent-call?runId&roomKey&userId&token`. The worker routes by `roomKey`, so browser and Simson land in the **same** `CallAudioRoom` instance.
4. Simson's media bridge connects to `/ws/simson-media` with the 5-part signature. The object validates it and, once the browser joins, answers `{"type":"ready"}`, then notifies the agent socket `simson_connected`.
5. Simson dials the customer. Ringback/voice frames flow: phone <-> Simson <-> object <-> browser, 50 frames/second/direction at steady state.
6. The browser polls `GET /api/whatsapp/calls/[runId]?refresh=1` without overlapping requests, every 1.8 seconds during setup and every five seconds with media connected. the route proxies `getWhatsAppCall(runId)` to Simson and mirrors state (`ringing`/`active`/terminal + `failure_code`) into `voice_calls` — this is how the UI learns the customer picked up or the call failed.
7. Hangup paths:
   - Agent presses End: browser sends `stop` on the socket, closes it, and `DELETE /api/whatsapp/calls/[runId]` tells Simson to end the run.
   - Customer hangs up: Simson closes the media socket; the object forwards `simson_disconnected`, the UI shows `ended`, and the poll reconciles the row.
   - Browser dies: object detects agent socket close, sends `stop` to Simson.

# 8. Inbound Call Lifecycle

## 8.1 Why the persistent listener architecture

Simson gives the application a hard budget of about 6–8 seconds from opening the inbound media socket to receiving `ready` or `reject`; Simson's own reference implementation uses a 6-second timer. The original implementation chained: row insert -> Supabase Realtime -> modal -> click -> mic permission -> POST /answer -> fresh WebSocket -> ready. A measured production attempt consumed 4.56 s just reaching the database claim, and the row even stayed stuck `active` on timeout. The redesign follows Simson's official starter architecture instead: browsers are already connected before the call exists.

## 8.2 Steady state (no call)

1. On dashboard load, the browser fetches `GET /api/whatsapp/calls/listener-tokens` and opens one persistent `/ws/agent-listen` socket **per authorized inbound-capable line**.
2. Sockets auto-reconnect with exponential backoff (1 s -> 30 s cap), refetch tokens near expiry or on failure, and send a light `ping` every 25 s (answered by the object's auto-response without waking it).
3. The `IncomingCallLine` object hibernates when idle — listeners stay connected at the edge with no billable object time.
4. A one-time banner offers to pre-grant microphone permission so the first real pickup doesn't burn the decision window on a permission prompt.

## 8.3 Ring and answer sequence

```
WhatsApp user calls +917428996006
  -> Meta -> Simson gateway 1192 (mode: "Incoming - App first, then existing route")
  -> Simson media bridge opens wss://.../ws/simson-media  (4-part HMAC, no X-Simson-Run)
  -> Worker routes by X-Simson-Media-Route to IncomingCallLine for that line
  -> object validates signature/subprotocol/uuid/skew/replay
  -> object instantly fans out "ringing" to every non-busy listener socket  (<100 ms)
  -> 6-second decision timer starts; voice_calls row inserted async (state ringing)

agent clicks Accept
  -> mic + playback pipeline initializes locally (permission already granted)
  -> {"type":"answer"} over the SAME already-open socket
  -> object (single-threaded) assigns winner synchronously:
       - clears timer, tells other listeners "answered_elsewhere"
       - sends {"type":"ready"} to Simson
       - sends {"type":"connected"} to winner
       - PATCHes row active with answered_by_user_id
  -> binary audio frames flow over the listener socket in both directions

alternatives:
  - all listeners decline / timer fires / no listeners at all
      -> {"type":"reject"} to Simson -> gateway falls through to office phones 1001/1007
  - winner socket dies after ready  -> {"type":"stop"}; call ends (NO re-ring, Simson semantics)
  - winner hangs up                 -> same stop path, row marked ended
```

## 8.4 Multi-agent and multi-line semantics

- First answer wins, atomically — the object processes messages serially, so two simultaneous accepts cannot both win.
- A listener already in a call is not offered new calls; the browser additionally auto-declines rings that arrive while it is busy so fallback isn't delayed.
- Multiple simultaneous inbound calls on the same line are independent sessions in the same object.
- Additional lines only need: Simson inbound Live-audio route + `simson_inbound_media_route_id` on their `whatsapp_config` row; each gets its own object and listener socket automatically.

# 9. Durable Object Design Notes

1. **Sharding:** never one global object. Outbound shards by Simson `run.id` (one call each); inbound shards by media route UUID (one line each). This is both the correct consistency boundary and the scale-out unit.
2. **Standard vs Hibernation API:** `CallAudioRoom` uses the standard `ws.accept()` API — fine because the object only lives for the call duration. `IncomingCallLine` uses `ctx.acceptWebSocket` with tags (`listener` / `simson`) and per-socket attachments `{role, userId, lineKey}` / `{role, sessionId, mediaRoute}` because listener sockets live for hours; the object is only in-memory while ringing or while media is flowing.
3. **Timers and hibernation:** `setTimeout` prevents hibernation, which is exactly what we want during the 6-second decision window; once the timer is cleared and no media flows, the object can sleep again.
4. **Ephemeral state is deliberate:** sessions map, offers, winners are memory-only. A hard object crash drops the sockets anyway; Supabase rows are the durable audit trail, not a coordination primitive.
5. **workerd pitfall:** binary WebSocket frames in workerd do **not** pass `instanceof ArrayBuffer` checks reliably. Production logs showed 1,000+ frames arriving on each side with `bytes: -1` and total silence because the forwarding code type-checked them away. Both objects now forward `event.data` verbatim for anything that isn't a string.
6. **Observability:** structured `console.log` in the objects (`simson upgrade`, close reasons) visible with `npx wrangler tail architech-wacrm`; frame-count logging was used during debugging and then removed.

# 10. Live browser audio and customer isolation

The browser opens an interactive AudioContext during the click, requests the microphone and loads /simson-audio-v1.js before dialing. Use HTTPS and serve this file as JavaScript. Capture starts forwarding after media readiness. Each 20 ms packet contains 160 signed little-endian PCM samples. The AudioWorklet preserves fractional sample positions. Playback starts at 40 ms of queued audio and sheds old frames above 120 ms. These thresholds apply to local buffering only.

Keep SIMSON_API_TOKEN on the CRM server. The outbound and inbound routes point to the same Worker. SIMSON_MEDIA_SIGNING_KEY verifies outbound audio. SIMSON_INBOUND_MEDIA_SIGNING_KEY can override it for incoming audio. Each account needs an approved sender in Pinnacle, a CRM line and a unique inbound media route mapped to that line. A new CRM login alone grants no calling permissions.

For shared production credentials set SIMSON_VOICE_LINES as a private Worker variable before onboarding additional customers. Example with placeholder IDs

~~~json
{"crm-account-uuid":{"whatsapp-config-uuid":{"from":"+12025550120","source":"media:22222222-2222-4222-8222-222222222222","inbound":"33333333-3333-4333-8333-333333333333"}}}
~~~

Use the real account and config IDs. The inbound value must match the CRM line's simson_inbound_media_route_id. Omit either direction to disable it. Once enabled the map denies unlisted lines. Without this variable, existing installations rely on account membership, line permissions, database line configuration and the approved sender list. A shared source reservation can return source_busy. Use a separate approved outbound source for simultaneous calls. Never retry with a different key after an uncertain response.

### Rollout checks

Deploy the CRM Worker and its versioned worklet together. Keep existing Worker secrets. Check that /simson-audio-v1.js returns JavaScript over HTTPS on the CRM domain. Confirm that the inbound route belongs to the intended customer line and that a user without line access receives no listener token. On an authorized test number, check both call directions, two-way speech, mute, end and redial. A busy browser source and a full number are separate errors. Use the Simson request ID when diagnosing failed requests. Never log audio, signed WebSocket URLs or authorization headers.

# 11. Simson Dashboard Configuration (production reference)

- Voice node: `s-pin.vipsy.in:15061` — the **local media bridge must be enabled** by the Simson/Vipsy administrator, otherwise API calls stay `queued` forever and nothing reaches the WSS endpoint.
- App ID: `4658263a-f643-4cfb-a151-ff58c785f36f`
- Gateway: `WhatsApp test line 96006`, dial code `1192`, number `+917428996006`
- Outbound:
  - extension `1010  WhatsApp CRM Browser Audio` (app media uses private loopback)
  - Live audio route mode `Outbound - use app audio only`, media source `media:a1e2bc18-9d18-4be2-a34b-183f125423ea`
  - office dial-out rule `*802` unchanged
- Inbound:
  - Live audio route mode `Incoming - App first, then existing route` on the number/gateway itself
  - inbound media route id `790fbd53-687f-4cd5-973a-7489a3469762` (stored in `whatsapp_config.simson_inbound_media_route_id` **without** the `media:` prefix)
  - fallback ring group: office phones `1001`, `1007`
  - extension `1011` was created experimentally but is unnecessary at gateway-level routing and should not sit in the ring group
- Both Live audio routes point at `wss://whatsapp.architechlabs.in/ws/simson-media` and currently share one audio signing key (`SIMSON_MEDIA_SIGNING_KEY`). Simson recommends separate inbound/outbound keys; set `SIMSON_INBOUND_MEDIA_SIGNING_KEY` for a separate incoming key without architectural change.

# 12. API Reference

```
POST   /api/whatsapp/calls                        start outbound call
GET    /api/whatsapp/calls/[runId]?refresh=1      read/poll outbound state (proxies Simson)
DELETE /api/whatsapp/calls/[runId]                end outbound call
GET    /api/whatsapp/calls/listener-tokens        per-line inbound listener tokens (auth: inbox.send)
POST   /api/whatsapp/calls/[runId]/answer         410 Gone - superseded by listener sockets
POST   /api/whatsapp/calls/[runId]/decline        410 Gone - superseded by listener sockets
POST   /api/simson/webhook                        Simson event ingestion (outbound lifecycle events)
```

WebSocket endpoints (handled by the worker before Next.js):

```
/ws/simson-media   Simson media bridge (signed, simson.pcm.v1)
/ws/agent-call     outbound browser media socket (token-authenticated)
/ws/agent-listen   inbound persistent listener per line (token-authenticated)
```

# 13. Operations

- **Deploy:** `npm run deploy` (OpenNext build + `wrangler deploy --keep-vars`). DO migrations are applied from `wrangler.jsonc` automatically.
- **Secrets:** deploys never touch vars/secrets because of `--keep-vars`/`keep_vars`. Changing `SIMSON_*` or Supabase secrets requires `npm run setup:production`.
- **Logs:** `npx wrangler tail architech-wacrm --format pretty` — DO console output appears inline. Long-lived WebSocket requests flush their logs when the socket closes.
- **Tests:** `npx vitest run src/lib/simson` — signature verification (4/5-part, skew, replay), listener tokens, first-agent-wins, answered-elsewhere, no-listener reject, 6-second timeout. `npx tsc --noEmit` clean.
- **DB verification query:**

```sql
select id, direction, state, created_at, answered_at, ended_at,
       round(extract(epoch from (answered_at - created_at))::numeric, 2) as answer_after_seconds
from public.voice_calls
order by created_at desc
limit 10;
```

# 14. Incident History — Debugging Lessons (worth reading before touching this code)

1. **Simson never opened the WebSocket at all** — root cause was the disabled local media bridge on the voice node, not CRM code. Symptom: API accepted runs, state stuck `queued`, zero inbound connections.
2. **Answer timeout race** — Supabase-Realtime-then-fresh-socket answering consumed the entire 6–8 s Simson budget; fixed by the persistent listener redesign documented here.
3. **Stale `active` row** — timeout cleanup only matched rows still in `ringing`; fixed by unconditional terminal reconciliation in the object.
4. **Total silence on outbound despite connected call** — CRM idempotency UUID != Simson `run.id`; browser and Simson landed in different objects. Fixed by returning `roomKey: run.id` and routing the agent socket by it.
5. **Total silence even with both sockets in the same object** — `instanceof ArrayBuffer` is false for workerd WebSocket frames, so every one of 1,000+ frames per side was dropped at the forwarding guard. Fixed by forwarding `event.data` verbatim.
6. **Silence because the AudioContext was suspended** — it was created after a 6-second `await` chain, outside the click gesture. Fixed by creating/resuming it synchronously in the click handler.
7. **Choppy outgoing audio** — 2048-sample capture buffer burst multiple frames per tick and the playback queue could drift without bound. Fixed with 1024-sample capture, a 200 ms jitter clamp, and 3200-byte send backpressure.
8. **Inbound routing confusion** — extension `1011` in the ring group was unnecessary; the correct model is a number/gateway-level `Incoming - App first, then existing route` media route.

# 15. Known Limitations

- Agents must accept within ~6 seconds of the ring; this is a Simson platform constraint of the "app first" mode, not a CRM bug.
- Caller identity on inbound currently shows as `Unknown` — Simson does not pass caller metadata on the media socket; correlating Meta call webhooks is future work.
- Browser ringing requires an open CRM tab; there is no push/service-worker background ringing yet.
- Once `ready` is sent, a browser disconnect ends the call rather than falling back to phones (Simson semantics).
- Access revocation is not instantaneous for already-open listener sockets (bounded by reconnect/token lifecycle).
- True simultaneous CRM + phone ringing is not offered by Simson's app-audio modes; the implemented product behavior is CRM-first with office-phone fallback.

# 16. Future Improvements (not implemented)

- Caller-ID correlation via Meta `calls` webhook field or Simson headers; contact matching and conversation linking for inbound rows.
- Migration of the audio pipeline to an `AudioWorklet` (Simson ships a reference `audio-worklet.js`) for glitch-free capture/playback off the main thread.
- Rotate inbound and outbound media signing keys independently.
- Instant access-revocation by revalidating line grants inside the object on ring/answer.
- Multi-call queuing UI (currently one visible incoming call at a time per browser).

# 17. File Map

```
broadcast-worker.mjs                                    WebSocket routing + worker entry
wrangler.jsonc                                          DO bindings + migrations
src/lib/simson/call-audio-room.ts                       outbound media bridge DO
src/lib/simson/incoming-call-line.ts                    inbound line coordination DO
src/lib/simson/incoming-call-line.test.ts               unit tests
src/lib/simson/client.ts                                Simson REST API client
src/lib/simson/webhook-signature.ts                     HMAC helpers (Node side)
src/lib/simson/webhook-signature.test.ts
src/types/cloudflare-workers.d.ts                       minimal workerd/DO typings
src/app/api/whatsapp/calls/route.ts                     outbound start
src/app/api/whatsapp/calls/[runId]/route.ts             outbound status/end
src/app/api/whatsapp/calls/listener-tokens/route.ts     inbound listener tokens
src/app/api/simson/webhook/route.ts                     Simson event webhook
src/contexts/voice-call-context.tsx                     listener lifecycle + global ring state
src/hooks/use-voice-call.ts                             capture/playback + call control
src/components/inbox/draggable-call-card.tsx            floating draggable card shell
src/components/inbox/active-call-bar.tsx                active call card
src/components/inbox/incoming-call-modal.tsx            incoming call card + ringtone
src/components/inbox/voice-call-setup-banner.tsx        mic preflight banner
src/app/(dashboard)/dashboard-shell.tsx                 global mounting point
supabase/migrations/090_simson_voice_calls.sql          voice_calls baseline
supabase/migrations/092_incoming_voice_calls.sql        inbound columns + RLS
```

# 18. Glossary

- **Simson / Vipsy** — the hosted voice platform bridging SIP phones and WhatsApp calling.
- **Media bridge** — the node-side component that opens the signed WebSocket to the CRM; must be enabled server-side.
- **Media route** — Simson's identifier for a Live-audio WebSocket configuration (`media:<uuid>`).
- **Run** — one outbound call attempt in Simson; its `run.id` keys the outbound Durable Object.
- **Media session** — the UUID of one media WebSocket connection; keys inbound `voice_calls` rows.
- **PCM16LE 8 kHz mono** — the raw audio format on the wire: 20 ms = 160 samples = 320 bytes per frame.
- **Durable Object (DO)** — Cloudflare's strongly-consistent single-instance stateful worker; here used as a per-call/per-line WebSocket switch.
- **Hibernation API** — DO WebSocket mode that lets idle sockets stay connected at the edge without billable object time.

## Optional voice sync during WhatsApp onboarding

Only enable this when both servers use the same Meta app and customer grants may be shared with Simson. Enable the developer token UUID on Simson first. Set SIMSON_LINE_SYNC=yes on the CRM server with the default production API origin. Leave it unset for manual setup. SIMSON_VOICE_LINES restrictions still apply.

Onboarding syncs the selected phone. Settings > WhatsApp > Sync numbers reconciles other numbers and retries partial failures. Platform system tokens are excluded. A failed voice sync leaves messaging connected. Resolve existing incoming mapping conflicts manually. Disable sync on both servers to stop future imports. Existing lines and mappings remain.

# 19. Phone numbers (carrier DID/PRI and SIM trunk lines)

Customers call and receive on numbers Simson sells as trunk lines, from the **Phone** page, the chat header and the contact card. The call bar, incoming call card, call log, `calls.*` permissions and line grants are the same as for WhatsApp. Audio uses the same `/ws/simson-media` relay.

**Tenancy.** One token and wallet serve the whole deployment. Each line's `customer_ref` is the CRM account id, set server-side, and every list, call and routing request matches it (`src/lib/simson/trunks.ts`). `public.phone_lines` (migration 100) mirrors the account's lines.

**Buying.** Only owners and admins of accounts listed in `SIMSON_NUMBER_ACCOUNTS` (comma-separated ids, or `*` for every account; empty means nobody). Others see "Contact us to get a number". Customer payment is collected outside the CRM.

**Simson setup, per number, in this order:**

1. Open and fund the wallet (Platform administration > Numbers & credits) and give the CRM token trunk access `spend`.
2. Choose a dedicated, approved outbound developer route for the number's gateway.
3. Create a live audio route on that route's `source_endpoint_id`: mode `outbound`, URL `wss://whatsapp.architechlabs.in/ws/simson-media`, signing key `SIMSON_MEDIA_SIGNING_KEY`. Without it the CRM ends the call and reports the number as not set up, rather than ringing a desk phone.
4. For incoming calls, create a live audio route on the gateway endpoint: mode `always`, same URL, signing key `SIMSON_INBOUND_MEDIA_SIGNING_KEY` (or the outbound key).
5. Publish the offer: route, kind, number, assignment, outbound and inbound credits.
6. Assign it: buy it on the Phone page, or `POST /v1/developer/trunks/lines` with `customer_ref` set to the CRM account id.

**Spend limits.** A number calls only its own country; `SIMSON_CALL_COUNTRIES` adds calling codes (for example `971,44`; `1` and `7` each cover several countries). Each account may place `SIMSON_DAILY_CALL_LIMIT` calls from phone numbers per UTC day (default 200), counted in `voice_calls`. Purchases are logged in `audit_log` as `phone_number.purchase`.

Deploy migration 100 before the code. Members need a grant for the number in permission settings; owners and admins have it already.

### Using phone numbers from the app

- **Platform owner:** Platform console > Phone numbers assigns any offered
  number to an organization. It spends Simson credit, ignores
  `SIMSON_NUMBER_ACCOUNTS`, never charges twice for a repeated request and is
  written to the audit trail.
- **Organization owner or admin:** Phone > "Who can use it" grants a number to
  team members. It is the ordinary line grant (`rbac_manage` action `lines`);
  calling and receiving still follow the member's `calls.*` permissions.
- **Status:** Simson reports whether a number is switched on and how incoming
  calls are routed, not whether its gateway is online.
- **Release:** the Simson API has no operation to release or move a number.
  Disabling the offer in Simson pauses it.

