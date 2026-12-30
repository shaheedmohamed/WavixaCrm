# WavixaCRM — Project Notes

## «No reachable devices» + connection-drop send failures — root causes (2026-12-30)

Owner-reported red banners in the app: «No reachable devices for recipient …»,
«Connection Closed», «Session is not connected (state: RECONNECTING)». Three
stacked causes, all fixed at the source (engine + CRM):

- **A silent socket blacklisted contacts.** The engine keepalive tears the
  socket down after ~35s without inbound data (`Connection was lost`). While
  the socket was dying, every usync device query timed out (15s chunk → 10s
  per-jid isolation), and `getDeviceList` cached each timed-out jid in
  `deadDeviceJids` for **10 minutes**. After reconnect, every send to those
  contacts failed with «No reachable devices» even though they were chatting
  with us. Now: `markDeviceJidDead` only records a jid when the socket looks
  healthy (`isOpen` + recent data), TTL is 60s (`DEVICE_DEAD_TTL_MS`), and
  `deadDeviceJids` is cleared on `onLoginSuccess` (reconnect).
- **Transport errors masqueraded as a recipient verdict.** `getDeviceList`
  swallowed `Connection was lost` / `Connection Closed` and returned `[]`, so
  `sendWAMessage` threw «No reachable devices» (HTTP 422
  `NO_REACHABLE_DEVICES`, classified **definite** → the agent had to retry by
  hand). Now `isTransportError` is rethrown from `getDeviceList` and the
  pre-stanza phase of `sendWAMessage` tags it `preSend = true`; the route
  answers **503 `SESSION_NOT_CONNECTED`** (safe same-row retry). A drop AFTER
  the stanza was written (ack never arrived) answers **504 `SEND_AMBIGUOUS`**
  — the CRM reconciles instead of re-sending blindly (frozen state machine
  rule: never mark an ambiguous send failed). `query()` tags `sendNode`
  failures `preSend` (nothing written); `pendingQueries` rejections from
  `end()` stay post-write.
- **One empty device list = permanent failure.** `sendWAMessage` now re-queries
  once (dropping `deviceListCache` + dead entries, 400ms apart) before
  throwing, and logs `no reachable devices for recipient after re-query` with
  the queried forms so a genuine no-devices case is diagnosable.

**CRM side (`CrmController` + `RetryCrmMessageJob`).**
- `WhatsAppEngineReconciler::classifyError` maps `SEND_AMBIGUOUS` (and 504) →
  `ambiguous`.
- `sendMessage` / `sendMedia` / `performStoredMessageRetry` (the extracted core
  of `POST /crm/messages/{id}/retry`, shared with the job) now call
  `maybeScheduleMessageRetry` before marking a row failed. Pre-send session
  down (`isPreSendSessionDown`: 409/503 `SESSION_NOT_CONNECTED`) → capped
  same-row retry chain (6 hops, 6→60s backoff); `NO_REACHABLE_DEVICES` → same
  chain, cap 2. The response is `{success:true, queued:true, message:<row
  status=retrying>}` so mobile/web show 🕐 instead of a red failure, and the
  retry job re-enters `performStoredMessageRetry` with the SAME row +
  idempotency key (`cref_*` / `crm_*`), never minting a second stanza.
  Post-write `SEND_AMBIGUOUS` and all other failures behave as before.
- Deploy note: engine changes need `npm run build` + `systemctl restart
  wavixa-engine`; the new job class needs the three `wavixa-crm-queue*`
  workers restarted (long-running workers keep old classes in memory).

## Sticker system — picker, auto-library, engine send (2026-12-19)

WhatsApp-parity stickers end-to-end. Three layers, read before touching any:

- **Engine send.** `WaClient.sendMediaMessage` takes `type:'sticker'` —
  encrypts with the IMAGE HKDF family (WhatsApp sticker keys == image keys,
  same reason inbound stickers decrypt as 'image'), uploads via the image
  CDN path, and emits `stickerMessage` with real webp dimensions parsed by
  `MediaManager.parseWebpInfo` (RIFF chunks: VP8X animated flag, VP8/VP8L
  14-bit dims) — never hardcode 512x512. `contextInfo:{}` is REQUIRED on
  media messages or phones render shells that never fetch media (same
  lesson as ptt). Verified live: `delivered` on a real send. The media-send
  route has NO type whitelist — it casts blindly into sendMediaMessage.
- **Tenant library (`crm_stickers` + `CrmStickerLibrary`).** Deduped by
  content sha256 per owner — the same sticker re-sent in 50 chats is one
  row. Rows are REFERENCES into crm_media, never copies. Capture is lazy:
  `GET /crm/stickers` scans the newest 200 sticker messages before listing
  (self-healing, no ingestion hooks); `crm:backfill-stickers` one-shotted
  the full history (102 distinct). Favorites pin to top via
  `POST /crm/stickers/from-message` (chat bubble «حفظ في الملصقات»),
  recents rank by `last_used_at`. **Storage gotcha:** engine-downloaded
  media lives in the MAIN Wavixa backend tree
  (`/var/www/Wavixa/backend/public/storage/crm_media`), CRM uploads in the
  CRM tree — resolution must try BOTH (the library's `localPath` and
  sendMedia's media_url resolution do).
- **Pairing bootstrap sync.** `HistorySync.recentStickers` (proto field 11)
  carries the phone's actual sticker favorites as CDN metadata — the
  processor downloads each tiny webp inline (capped 40, parallel), and the
  payload rides `history.sync` → webhook `stickers[]` → captured as
  FAVORITES. Only fires on (re)pairing — existing accounts rely on chat
  capture instead.
- **Mobile.** `EmojiStickerDock`/`LazyEmojiStickerDock` wrap the emoji
  panel with a WhatsApp-style bottom tab strip (emoji/stickers) — both
  panes stay mounted once shown. `StickerPanel` paints first from localDb
  kv (`sticker_library_v1`) then refreshes. Picking a sticker sends
  instantly with an optimistic bubble (no outbox — media rule): the app
  posts JSON `type=sticker` + `media_url` (NO file upload — backend
  resolves the already-local file to engine `localFilePath`, so sticker
  sends cost a tiny JSON round-trip). Long-press a picker cell removes it.

## Status viewer — overlay suspension (2026-12-19)

Resharing a status opens the composer/editor ON TOP of the still-mounted
viewer — playback and auto-advance used to keep running underneath: video
audio kept sounding while publishing and the ring auto-advanced through
contacts as if still watched. Fix: `StatusViewer` takes a `suspended` prop
(parent-driven hard pause) and merges it with the long-press pause and the
viewers sheet into `playbackHalted`, which gates BOTH the media players and
the image/text auto-advance animation. Wired in `StatusesScreen`
(`composer !== null || editMedia !== null`) and the status-quote viewer in
`ChatRoomScreen` (`!!statusReshareMedia || !!statusComposerSeed`). Any new
overlay over the viewer must extend the suspension condition.

## Disk-space emergency + status-media prune (2026-12-19)

The server hit **100% disk (1.8G free)**. Root cause: the whatsapp-engine
eagerly downloads EVERY contact status (story) into
`/var/www/Wavixa/backend/storage/app/public/crm_media` and nothing ever
deleted them — 103GB of the 124GB store was status media, though the app
only renders the last 30h of stories. Growth was ~3.4GB/day.

**What shipped (owner-approved):**
- `crm:prune-status-media --hours=48` (`app/Console/Commands/
  CrmPruneStatusMedia.php`) — deletes BOTH the media file and the
  `whatsapp_statuses` row past the retention window. Safety rails: never
  unlinks a basename referenced by any `whatsapp_messages` row or a
  within-window status; only `media_*`/`crm_*` names inside the two known
  crm_media dirs (engine store + CRM `public/storage/crm_media`) are
  reachable; `--dry` reports first. First run freed **97.3GB** (58,524
  rows, 43,949 files). Scheduled `cron('0 4 */2 * *')` in
  routes/console.php — do NOT remove without an alternative, the disk
  refills within weeks.
- Steady state after prune: chat media (17.9GB, legit, grows slowly) +
  ~48h of status media (~7GB rolling).
- There remain ~11GB of truly orphaned files (referenced by nothing —
  failed/deduped downloads). Not yet cleaned; a future sweep can delete
  on-disk files with no DB reference older than 48h.
- MySQL binlogs were accumulating unbounded (5.9GB) — now
  `SET PERSIST binlog_expire_logs_seconds = 259200` (3 days, survives
  restart, no replication exists). Purge with `PURGE BINARY LOGS BEFORE`
  as root socket user if they balloon again; `wavixa_user` lacks the
  privilege.
- `/var/www/WavixaCRM/apk` retention (owner rule 2026-12-19): keep ONLY
  the newest 4 versioned releases — `release-apk.sh` prunes older
  `wavixa-v<vc>-*` artifacts automatically after every successful publish.
  The `wavixa-latest.apk`/`carebot-latest.apk` pointers never match the
  prune glob. v47-and-older can't even update in-place (key rotation).
- `/root/.cache/puppeteer` (626MB) is the LIVE callbridge Chrome binary —
  never clean it blindly.

## Share-target open/close loop — expo-share-intent relaunch rewrite (2026-12-19)

Symptom: sharing a photo to CareBot made the app flicker open/close forever.
Root cause chain:

- Some sharing apps embed the target activity in THEIR OWN task despite
  `launchMode=singleTask` (react-native#39553 quirk — Files, Telegram,
  several galleries).
- Upstream's fix relaunches into the app task from inside
  `handleShareIntent` — far too late (React already booted in the foreign
  instance) and DETERMINISTICALLY boomeranged: `startActivity` is processed
  before `finish`, so singleTask routing finds the still-alive foreign
  instance and redelivers the intent to it → relaunch again → infinite loop.

Fix lives in `patches/expo-share-intent+9.0.0.patch` (patch-package —
regenerate with `npx patch-package expo-share-intent` after editing
node_modules, and DELETE `node_modules/expo-share-intent/android/build`
first or the patch gets polluted with build artifacts):

- `ExpoShareIntentReactActivityLifecycleListener.onCreate` does the
  relaunch EARLY (before React boots): if a SEND/SEND_MULTIPLE intent lands
  in a non-task-root activity → stash the intent in the singleton,
  `finish()` FIRST, then post a 300ms-delayed `startActivity` (copy +
  FLAG_ACTIVITY_NEW_TASK) from the application context. By the time the
  start is routed the foreign instance is gone, so no boomerang. Worst-case
  residual race degrades to "share lost, retry works" — never a loop.
- `handleShareIntent` no longer relaunches AT ALL — shares arriving in
  foreign-task instances (warm edge cases) are processed in place; the data
  flow never depended on task placement.
- Recents-history guard: intents with FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY
  are not re-stored, so a consumed share never reopens the picker when the
  app is relaunched from Recents (the openbot/Telegram stale-share bug).

The share pipeline otherwise: SEND/SEND_MULTIPLE filters for
text/image/video/audio/application on MainActivity (config plugin in
app.json) → worker-thread copy of provider content into cacheDir (patch —
upstream did it on the main thread) → `useShareIntent` event →
`IncomingShareController` → picker → MediaComposerModal/StatusComposer.
Device-verified pipeline pieces: no JS crash reports (the loop was fully
native), API traffic healthy on v49 — the bug was share-specific.

## Scheduled messages — drumroll picker + the config-cache auth trap (2026-12-19)

Owner asked for WhatsApp-style exact-time scheduling (long-press the send
button). The backend pipeline already existed end-to-end
(`crm_scheduled_messages` + `crm:send-scheduled` every-minute cron + full
CRUD at `/crm/messages/schedule` etc.) but had NEVER sent a single row —
zero rows in table history. Root cause chain, both halves now fixed:

- **`env('WHATSAPP_API_KEY')` never existed** in `.env` (the real variable
  is `WHATSAPP_SERVICE_API_KEY`), so the command sent «Bearer » and the
  engine 401'd every attempt.
- **The deeper trap: config is CACHED in production**
  (`bootstrap/cache/config.php` exists), and Laravel skips loading `.env`
  entirely once it is — even the correctly-named `env()` call returned
  null. Canonical access in this codebase is
  `config('services.whatsapp.api_key', ...)` (the services.php entry reads
  the env at cache-build time). **Never use bare `env()` outside config
  files in this project** — it silently returns null in production.
- Verified live end-to-end: row due → cron fires → engine accepts →
  `status=sent` with a real WA message id → **`delivered`** on the device.

Mobile: long-press the send button (only enabled with text present) opens
the schedule sheet — now with `components/ScheduleTimePicker.tsx`, a pure-
RN drumroll (date/hour/minute/ص-م columns, snap scrolling, 30-day ceiling
matching the backend validation). The fixed preset buttons were removed —
the wheel covers every exact time and keeping both overflowed small
screens. `onChange` always emits a valid future Date (past times roll to
tomorrow), so confirm never gets server-rejected. Mount-time clock
snapshots in the picker are deliberate (a drumroll must not rebase
mid-spin) — the react-hooks/purity disables there are intentional.

Gotcha: `useState` initializers + ref writes during render trip
react-hooks/refs and react-hooks/purity in this codebase's eslint — write
refs inside useEffect only.

## Rich WhatsApp-style notifications — data-only FCM pipeline (2026-12-19)

Owner complaint: notifications looked nothing like WhatsApp — no avatars,
no group sender names/icons, no reaction notifications, and the رد/مقروء/كتم
action buttons never appeared at all.

**Fatal native packaging root cause.** The published v52 APK contained the
rich-notification JS but ZERO native classes for `@notifee/react-native` or
`expo-task-manager`: `mobile/package.json` still carried the temporary
`expo.autolinking.exclude` workaround from commit `e223c41`. That workaround
must NEVER return. Lazy `require()` in `callPush.ts` is the correct backwards
compatibility guard for old binaries; autolinking exclusion makes the feature
dead code in every new binary. v52 is therefore a native-broken build and the
server must never send it data-only visible pushes.

**Three delivery/registration traps, all real:**
1. Hybrid pushes can never render rich cards. FCM delivers a
   `notification`+`data` message straight to the tray when the app is
   backgrounded/killed; the data half only arrives on tap and the headless
   task never runs.
2. Headless task registration must happen in the entry file. Expo Router does
   not load `_layout.tsx` when the OS cold-starts the app for a background
   task. `mobile/index.js` side-effect-imports `./src/services/callPush`
   BEFORE `expo-router/entry`, and `package.json → main` points at it. Do not
   move `TaskManager.defineTask` back behind a screen/layout import.
3. Expo's task payload is nested. In JS the task's `data` is the serialized
   Android RemoteMessage; the actual FCM data map is one level deeper at
   `data.data`. `dataString` is only Expo copying the FCM `body` key — ours is
   human text, not JSON — so never parse it blindly. Use/keep
   `extractTaskPayload` in `callPush.ts`; missing this unwrap makes even a
   perfectly registered headless task receive no `type` and silently do
   nothing.

**Server shaping (`ExpoPushService::notifyIncoming`).** Tokens already store
`version_code`; vc >= 53 gets DATA-ONLY high-priority pushes with
`direct_boot_ok`, older builds keep the legacy hybrid. CRITICAL: omit BOTH
top-level `notification` and `android.notification` for rich builds — either
one makes FCM treat the push as tray-direct. The gate is exactly 53 because
v52 lacks the native modules. Rich payloads carry structured buffered lines
in `messages_json` (`t` text, `s` sender, `j` sender jid, `sid` session id,
`ts` ms timestamp, `id` message row id) plus `conversation_title` and
`latest_body`. The server cache keeps the last 6 entries per user+conv for
30min, dedupes by row id, migrates legacy string lines, strips the rich-only
keys for legacy recipients, and byte-caps the payload (FCM is 4KB). The
invisible `msg.sync` sibling still runs before the mute gate so muted chats
download like WhatsApp while staying silent.

**Mobile rendering (`callPush.ts`).** `showMessageNotification` posts a real
Android `MessagingStyle` card (not just BIGTEXT): per-sender lines/persons,
group conversation title, circular contact/group `largeIcon`, actions
رد/مقروء/كتم, timestamp of the latest message. It creates/uses channel
`wavixa_messages_v4` headlessly and falls back to BIGTEXT if rich validation
ever throws — a notification may degrade, never vanish. Avatar pipeline:
`/api/crm/avatar/<id>` and `/api/crm/sender-avatar?session_id=&jid=` both
authenticate via `?token=` QUERY PARAM (not Authorization); client baseURL
already ends in `/api`, so strip that prefix from stored `/api/...` paths.
The headless task downloads images into `cacheDirectory/notif_*.jpg` (24h
cache, atomic tmp→final move, 3.5s cap) because Notifee/Fresco cannot attach
the bearer token. Foreground: the expo `setNotificationHandler` in
notifications.ts returns SILENT for `msg.incoming/msg.reaction/msg.sync` or
foreground deliveries double-render. On-screen conversation stays silent in
the task too (in-chat tone covers it).

**Buttons — each verified against its endpoint.**
- رد → POST `/crm/messages/send` {conversation_id, message} — apiClient
  self-hydrates the token from AsyncStorage even headless.
- مقروء → GET `/crm/conversations/<id>/messages?limit=1` non-peek zeroes unread.
- كتم → POST `/crm/conversations/<id>/mute` {muted:true, until:+8h} + local
  `chatPrefs.mute` mirror. Server-side mute gate then suppresses future
  visible pushes while msg.sync keeps the thread fresh.
Both `onBackgroundEvent` AND `onForegroundEvent` handle ACTION_PRESS —
foreground taps never reach the background handler.

**Group senders + reactions.** Incoming group webhooks pass the real
`sender_name`, `sender_jid`, `session_id`, and message timestamp; the server
no longer relies on lossy «sender: text» strings for rich builds. Group member
icons resolve lazily through `/crm/sender-avatar` (LID/phone normalization
lives there). `messageReaction` pushes non-empty reactions on MY outgoing
messages to owner + assigned agent (`type=msg.reaction`, same conv tag) and
reactions on MY status to the owner without conversation actions. Un-reacts
and own-device echoes stay silent.

**Build/version warning.** The first valid rich build is vc 53. A manual
incremental `assembleRelease` once produced native-fixed APK bytes embedding
the OLD v52 JS bundle — packaging can consume stale generated assets. Never
publish manual artifacts; the only allowed flow is
`mobile/scripts/release-apk.sh`, whose pre-build cleanup + embedded-bundle
sha freshness gate exists precisely for this race. Do not build or publish
without the owner's explicit «ارفع».

## Overnight static auto-reply — timezone + once-per-night window (2026-12-20)

The production server and Laravel app run in **UTC**, but `outside_hours`
auto-replies mean local business time. `app/Services/AutoReplySchedule.php`
now owns the window math and uses the session owner's `users.timezone`
(falling back to app UTC only when invalid). Never compare `now()->format('H:i')`
directly for these schedules. The owner account for the Talaat Pharmacies
device (`whatsapp_sessions.id=32`, phone `201154465554`, user 158) is set to
`Africa/Cairo`; the active static row is `whatsapp_auto_replies.id=2`.

Configuration semantics are inverted on purpose: `work_hours_from=09:00` and
`work_hours_to=02:00` describe the delivery/work window, so `outside_hours`
fires exactly 02:00→09:00 Cairo. `reply_once` is FALSE — that legacy flag
suppresses a conversation for 30 days and must not be enabled for a recurring
nightly away message. Instead, a pure `outside_hours` static reply acquires
an atomic `Cache::add` flood lock whose TTL ends at the next workday start:
each customer gets ONE reply per overnight window even during a multi-message
burst, but can receive it again the next night. Do not weaken this back to
`has()+put()` — parallel PHP workers can otherwise double-send identical
replies. Dev phpunit is not installed in production (`vendor/bin/phpunit`
absent); verify the schedule with the small tinker/bootstrap assertion style
used in this session.

## Mobile offline parity — localDb (expo-sqlite) under chatCache (2026-12-16)


`mobile/src/services/localDb.ts` is the durable store; `chatCache` keeps its
in-memory API so NO screen changed its render path — SQLite only replaces
the AsyncStorage snapshot and serves catch-path fallbacks.

- **Schema** (`wavixa.db`, sync API, WAL): `convs(scope,id,ord,pin,data)`
  capped 250/scope, `threads(conv_id,data,updated_at)` capped 60 (room tail
  blob, 40 msgs), `msgs(conv_id,id,ord,data)` unbounded accumulated history,
  `meta(k,v)` for chat lists.
- **Lazy `require('expo-sqlite')`** — never a static import: an OTA'd JS
  bundle running on a pre-sqlite binary must throw inside `init()` and
  degrade to the AsyncStorage path, not crash at module load. Every
  `localDb.available` check in chatCache has the old AS code behind it.
  **Adding expo-sqlite needs a NEW native build** — JS-only OTA can't
  ship it.
- **Migration**: hydrate reads SQLite first; empty+AS-snapshot-present →
  loads AS into memory then `_seedDb()` copies it into SQLite once.
- **Offline fallbacks (catch-path only, online flow untouched)**:
  `fetchLatestWindow` paints `getRecentMessages(80)` when the first load
  fails and no real rows are held; `handleLoadOlder` pages
  `getOlderMessages(beforeId)` — `hasMoreOlder` only goes false when the
  store is empty AND the request truly had no response (`!err.response`).
- **Owner safety**: `wavixa_cache_owner_v1` (AsyncStorage) gates hydrate;
  `clear()` calls `localDb.init()` before `clearAll()` because it can run
  pre-init on an owner mismatch — otherwise stale sqlite rows survive.
- **Outbox** (`services/outboxService.ts` + `outbox` table): a text send
  that fails with NO HTTP response (`!err.response`, non-timeout) is
  persisted with its `client_temp_id` as `client_ref` → bubble flips
  `pending`→`queued` (clock icon). Flush = FIFO `sendMessage` replay with
  the SAME ref — the `cref_*` idempotency key makes duplicates impossible.
  Triggers: realtime `connected`, app foreground, 60s tick; init + first
  flush run from index.tsx's `token && uid` effect. `outboxService.on`
  events morph the bubble in place (`sent` adopts `res.message`,
  `failed` marks it) and `injectOutboxBubbles` re-adds queued rows as
  bubbles on room open — pending sends survive restarts. Terminal
  outcomes in `executeTextSend` call `outboxService.remove`; dismiss also
  removes. MEDIA is deliberately NOT queued (cache-dir files can vanish).
- Still missing for full parity: a conversation `updated_since` endpoint
  for incremental list sync, and queueing media sends once files are
  staged into the app's own documents dir.

### Offline gaps closed (2026-12-24) — eager text outbox + cold-start paint

Owner report: «لو النت مش شغال وبعت رسالة مبتظهرش إنها مستنية النت زي واتساب،
ولما افتح من غير نت الرسائل اللي وصلتني إشعارات مبتظهرش». Two real bugs:

- **Text outbox rows were written only AFTER the first attempt failed.**
  The axios wait can run 80s; leaving/killing the room in that window lost
  the send — no clock state, nothing queued. `executeTextSend` now
  enqueues BEFORE the first attempt (media already did), marks the ref
  in-flight, and `flush()` skips in-flight text rows — without that guard
  a flush tick racing the original attempt POSTed a concurrent copy, got
  DUPLICATE_IN_FLIGHT, and DELETED the durable row mid-flight.
  Client-side timeouts (`ECONNABORTED` on hanging mobile networks) and
  bare 504s now KEEP the row — same outcome matrix as media, because the
  `cref_*` replay dedupe-adopts instead of duplicating. Only server
  verdicts (SEND_AMBIGUOUS, real error responses, success) remove it.
- **`chatCache.getThread` read memory only.** Cold-starting into a room
  painted empty + spinner until the first fetch failed (up to 30s
  offline), even though the headless push sync had already written the
  tail into SQLite when the notification arrived. `getThread` now falls
  back to `localDb.getThread` synchronously and hydrates memory — rooms
  paint instantly online AND offline, exactly like the StatusesScreen
  snapshot pattern. The catch-path `getRecentMessages` paint remains as
  the safety net.
- Cross-reference: the same day's app-wide slowness/statuses/calls
  instability was server-side — the whatsapp-engine decrypt-retry
  livelock (85% CPU for 20h). Root causes + fixes documented in
  `/var/www/Wavixa/AGENTS.md` (2026-12-24 entry). NOTE: the engine has
  only ONE tree — `/var/www/Wavixa/whatsapp-engine`; the historical
  WavixaCRM copy no longer exists.

## Re-pair after WhatsApp logout produced no QR (2026-12-14)

Symptom: «إعادة الاتصال» on a logged-out device sat on «جاري تهيئة جلسة الربط»
forever. Two stacked bugs:

- **Stale creds win over QR.** Engine `Session.connect()` loads the creds
  file first; `creds.me` present → takes the "already paired" path
  (`waitForOpen`, ~15s) → server refuses the dead creds → returns
  `{mode:'qr', qr:null}`. `onClientClose`'s 401/403/419 logout path DOES
  `credsStore.delete()`, but `FileCredsStore`'s queued `save()` writes
  flushed AFTER the delete and resurrected the file — delete never cleared
  `pendingSnapshots`. Fixes shipped in
  `/var/www/Wavixa/whatsapp-engine`: `delete()` now drops pending snapshots;
  `onClientClose` also nulls `this.creds` (a later `disconnect()` saveSync
  can't resurrect); `connect()` wipes creds when the prior or stored state
  is `LOGGED_OUT` even if the file survived.
- **Enum truncation swallowed the poll.** `whatsapp_sessions.status` is
  `enum('pending','connected','disconnected')`; engine states like
  `logged_out`/`reconnecting`/`authenticating` thrown at
  `getDeviceStatus`'s `$session->update` → QueryException → catch →
  `qr:null` every 2s. Now maps engine states → enum
  (`connecting|authenticating|reconnecting|syncing`→`pending`, others→
  `disconnected`) before update. `SyncWhatsAppSessions` already had the
  `in_array` guard.
- Manual unblock for session 28: `rm data/creds/<token>.json` then
  `POST /api/whatsapp/connect/<token>` → QR generates immediately
  (`waitForQr` path needs creds without `me`).

## البياع seller bot — production mechanisms (2026-12-03)

Four systems layered on `SellerBotService` — read before touching bot code:

- **Local catalog mirror.** `seller_bot_products` syncs from the store's
  `GET /api/bot/products?q=&limit=N` (empty q = full catalog, ~31 rows) via
  `crm:sync-bot-catalog`, scheduled every 15 min in `routes/console.php`.
  `SellerBotService::searchCachedCatalog()` does Arabic-normalized
  (hamza/taa-marbuta/ya) token-overlap matching and is consulted FIRST in
  `runSellerTurn` and inside `healItems`/`matchProductByName` — the store's
  strict `?q=` search is the fallback. Fixes "المنتج مش موجود" on offer
  phrasing («عرض الاربع علب» → كنوكي). `landing_url` on each row is the
  product's ad subdomain (`msds-ghsyl-laslky.suqlive.com`).
- **CTWA ad context.** A customer's first message after tapping a Meta
  Click-to-WhatsApp ad carries `contextInfo.externalAdReply` + conversion
  fields. Engine `normalizeMessageContent` (HistorySyncProcessor.ts) emits
  `adContext {source,title,body,sourceUrl,advertiserName,ctwaClid}` →
  `message.received` → `messageReceived` stores it as
  `whatsapp_messages.payload['ad']`. `runSellerTurn` → `resolveAdProduct`
  matches it 3 ways: `sourceUrl` host === a product's `landing_url` host
  (most precise), slug-token overlap vs product `url`/`landing_url`, then
  title/body keyword search of the local catalog. The matched product is
  prepended to `$products` and a systemNote tells the model "العميل داخل
  من إعلان المنتج ده بالظبط" — no more guessing on «معلومات عن هذا».
- **AI badge.** `sendWAMessage` accepts `sendOpts.aiLabel` → pushes
  `{tag:'bot', attrs:{biz_bot:'1'}}` into the stanza (WhatsApp renders
  "AI ✦", private chats only). Routes take `ai`/`aiLabel` body params;
  every bot send is tagged via `sendText`/`sendInteractive` +
  `SendWhatsAppMessageJob` pass-through.
- **Human takeover — kill-switch semantics (2026-12-05 rewrite).**
  `whatsapp_conversations.ai_disabled_until` pauses the bot (checked at
  `handleIncoming` ~line 53), but ONLY an explicit stop command sets it —
  ordinary owner sends (phone or CRM) leave the bot running side-by-side
  with the human; the old "any human send pauses +15min" behavior was
  removed on owner request. `isBotStopText` matches «يوقف / أوقف / ايقاف /
  وقف / قف / stop / سيبه / اسيبه / اتركه / اتركوه / خليه بالأمر /
  خلوه بالأمر / اصمت / اسكت / سكت / بلاش / 🛑 / ⛔» (word-bounded) and
  pauses +`human_pause_minutes` (15). `isBotResumeText` («اشتغل / اشتغلي /
  كمل / resume / continue / go») clears the flag early. Fires from BOTH
  sides — owner sends (`messageReceived` unstored fromMe, `messageSent`
  non-bot sends) AND customer texts (`ProcessSellerBotMessageJob` scans
  raw burst rows pre-merge: stop → `sendOptOutAck` then pause; resume →
  clear then normal turn). The `sendTyping` composing→pause hold was
  REMOVED with the auto-pause (bot must not stop while the owner types).
  `fromMeLooksHumanReply` is now unused.
  **Send-time recheck:** `sendText`/`sendInteractive` re-read the flag right
  before dispatch — a stop command landing during the AI call still kills
  the in-flight reply (`send_suppressed` log event).
  **False-pause guards (2026-12-05):** `fromMeLooksHumanReply()` gates the
  phone-side path — a `fromMe` stanza is ignored when an identical-body
  outgoing row exists in the conv within 2 min (our own send echoing back
  before its message_id is stored) or when it lands <5s after the latest
  incoming (WA Business greeting/away + storefront auto-texts — no human
  types that fast). This stopped the constant unintended muting.

- **Burst batching (2026-12-05).** `ProcessSellerBotMessageJob` dispatch is
  delayed 8s; inside the per-conv lock it pulls every incoming row newer
  than `seller_bot_conversations.last_incoming_id` (6-min window) and runs
  ONE seller turn on the newest row — its body rewritten to
  "العميل بعت N رسايل ورا بعض…\n1) … 2) …" so the model answers all
  fragments in one reply. First `payload['ad']` in the batch is carried to
  the anchor; latest `payload['button']` wins if any row carries a tap.
  Cursor advances after the turn → sibling debounced jobs find an empty
  batch and exit (idempotent — no double replies).

- **Smarter product matching (2026-12-05).** Query keywords get stemmed
  in `keywords()` via `stemToken()` («المساج»→«مساج», «والمساج»→«مساج» —
  «جهاز المساج» used to miss BOTH catalog massagers). `searchCachedCatalog`
  adds a fuzzy lane: a ≥4-char keyword one UTF-8 edit from any name token
  scores 0.5 («ماساج»→«مساج», «كنوكى»→«كنوكي»). `matchProductByName` stems
  item-name tokens the same way. When ≥2 products tie at the top score,
  `$topTied` (out-param) triggers a systemNote forcing the model to list
  all candidates with prices and let the customer confirm — «تحب تفاصيل
  أكتر عن جهاز الجسم ولا اليد؟»

- **Anti-ban governors.** Bot traffic is reply-only, one merged turn per
  burst, no links, no proactive sends except the 6s post-confirm upsell
  (once/order). Backstop: `handleIncoming` skips + logs `rate_limited`
  after **200** `ai_reply` log rows in one conversation-hour (raised from
  25 on 2026-12-07, owner request) and **2000** account-wide — runaway-loop
  backstop only, real chats never hit it. Verified clean at
  onboarding: no pending sends, no auto-reply rows, no campaigns, no
  queued jobs on the store session. 2026-12-07: `callAI` gained a 7-model
  `:free` OpenRouter chain (`max_tokens ≥4000` for `:free` — reasoning
  models eat a 1k cap and answer EMPTY) for zero-credit outages, and
  `sendAiDownFallback` sends one holding reply per conv-hour when every
  AI lane fails — the customer is never left on read. The LIVE bot
  migrated to the Meta Cloud API port in `/var/www/Wavixa/backend/
  app/Modules/MetaTest/` (wavixa_db, settings id=1, phone_number_id=65);
  this CRM copy is disabled (`seller_bot_settings.is_enabled=0`) — keep
  changes mirrored anyway.

- **Own-device guard (2026-12-05).** `SellerBotService::isOwnDevice` —
  checked in `ProcessSellerBotMessageJob` (before the turn lock) and again
  at the top of `handleIncoming` — skips any conversation whose contact
  JID digits match a `whatsapp_sessions.phone_number` on THIS CRM cluster
  (any user — the pharmacy line is user 158 vs store's 184). Hosted
  numbers run their own WhatsApp-Business greetings/auto-replies;
  answering them makes two bots ping-pong (the 12-03/12-05 صيدليات طلعت
  loop). `seller_bot_settings.guard_exempt_phones` (JSON digit list)
  whitelists hosted numbers that should still get replies — the owner's
  test line `201024520482` is exempt on settings #3. Side effect: a hosted
  number that is ALSO a real customer (شهيد/pharmacy placed orders
  1205/1208) no longer gets bot replies — exempt it if that trade-off is
  wrong. `@lid` contacts can't resolve to a phone → pass through.

- **Short links were dead on arrival (2026-12-05).** `LinkMaskerService`
  rewrites every URL in outgoing text to `crm.wavixa.net/r/{code}` — but
  nginx's SPA fallback swallowed `/r/` (Laravel's `web.php` route never
  fired), so tapped links landed on the CRM homepage. Fix: nginx
  `location ^~ /r/` → fastcgi to the CRM backend, same as `/api/`. All
  previously-sent links work now. `/api/r/{code}` remains a valid alias.
- **Model/tag (2026-12-05).** `ai_model` on settings #3 =
  `anthropic/claude-sonnet-4.5` (OpenRouter; falls back to direct
  `gemini-2.5-flash` if OpenRouter dies — GEMINI_API_KEY is set). Outgoing
  tag text is now `*مساعد سوقلايف AI* ✦` (`AI_TAG` const — the `*…*`
  asterisks are WhatsApp bold markers, keep them). `guard_exempt_phones`
  contacts also skip the 25-replies/hour per-chat cap so owner testing
  can't trip the anti-loop governor.

- **Outgoing twin rows (2026-12-05).** Every `*AI*` reply was stored
  TWICE: `sendText` creates a queued row, then the engine's
  `message.sent` echo lands while `SendWhatsAppMessageJob` stamps the
  `message_id` — the echo's pending-row adoption required
  `message_id IS NULL` and an EXACT text match (always missed the
  `*AI* ✦` prefix) → twin insert. `messageSent` now adopts
  conversation-scoped candidates that are pending **or already stamped
  with this id** (the stamp can race between the two queries), matched by
  exact text or last-20-chars tail, single-candidate fallback for empty
  bodies. Same hazard lives in `messageReceived`'s fromMe upsert — left
  as-is since the engine doesn't echo API sends back through it.

- **Post-confirm upsell.** `confirmOrder` dispatches
  `ProcessSellerBotUpsellJob` (delay 6s) → `sendUpsell` picks up to 3
  `seller_bot_products` rows (same category first, then offer-carrying,
  in-stock only, excluding ordered ids) and sends them as quick-pick
  buttons `sbot_pick_<product_id>` (fallback: numbered text). `handleButtonTap`
  resolves the pick → seeds `last_products` → seller turn pitches it as a
  NEW order (customer data already in `collected`). Once-per-order via
  `seller_bot_orders.upsell_sent_at`; job self-gates on `submit_failed`,
  `is_enabled`, and `ai_disabled_until` (human takeover wins). `offers`
  rows are `{qty,label,price,save_text}` arrays — render `label بـprice`.

**Re-pairing wipes the bot (burned twice — sessions 24→25→26).** Every
new pairing mints a NEW `crm_dev_<uuid>` session (`initDevice`,
`pairing-sessions`) → the engine's one-client-per-phone dedupe retires the
old session AND wipes its creds → the `whatsapp_sessions` row gets deleted
→ `seller_bot_settings.session_id` FK `onDelete('cascade')` kills the
settings row AND `seller_bot_conversations`/`seller_bot_orders` (same FK).
`seller_bot_products` (`setting_id` FK) and `seller_bot_knowledge`
(`user_id`) survive — rebuild = new settings row + repoint products.
**Never re-pair the store number casually**: two paired sockets fight →
WhatsApp unlinks BOTH → repeated cycles look suspicious on the account.
Live session is **26** (`crm_dev_ad391c5f…`, user 184, settings id=3).

Bot gotchas already burned in: `isConfirmText` accepts confirm words
ANYWHERE in the sentence (leading-verb messages like «عايز ااكد اوردر»)
with negation/question guards; `healItems` qty-parses «4 علب» from item
names and live-resolves unknown product names via keyword search before
quoting; order phone resolves collected→PN JID→contact_phone and ASKS the
customer rather than submitting a LID (274641952219173-style digits =
`invalid_phone` at SuqLive).

## WhatsApp sends: definitive fix for "مش بتوصل + بتتكرر" (2026-12-13)

The recurring complaint had FOUR stacked causes; all are now closed:

- **App sends were invisible to the healer.** `sendMessage`/`sendMedia` go
  synchronous (no queue → `queued_at IS NULL`), and the 2026-12-12 echo-guard
  required `queued_at IS NOT NULL` → 499+ app rows could never auto-recover
  from "stuck sent" (single ✓ forever). Healer now accepts
  `queued_at IS NOT NULL OR sent_by_user_id IS NOT NULL` AND
  `s.user_id = messages.user_id` (the same-account guard that still blocks
  the 12-12 echo leak). It also now heals media/doc/location/contact types,
  not just `text` — a stuck image was the live repro (conv 9729 @lid).
- **Zombie job flood (recurrence of 12-06).** 39 `processing` rows on
  disconnected session 19 spun 115–170 attempts each for ~25h — every retry
  was a queued job that would late-send if the session ever reconnected.
  `SendWhatsAppMessageJob` now fails the row once
  `session.status='disconnected' && attempts >= 15` (~19min of backoff grace).
  Rows + `jobs` entries were cleaned manually on 12-13.
- **Mid-send kill duplicates.** Workers ran `--timeout=60` while engine HTTP
  calls take up to 100s → SIGKILL mid-encrypt → queue retry → second stanza.
  ALL FIVE worker units now run `--timeout=120`
  (`wavixa-crm-queue{,-2,-3}`, `wavixa-queue`, academy already 120).
  **There are THREE crm-queue services** — `ps aux` can show multiple
  `queue:work` rows legitimately; they're unit-managed (not orphans).
- **No end-to-end idempotency.** The engine's `clientMessageId` gate existed
  but every caller sent `Date.now()`. NOW: engine
  `IdempotencyManager` records per-token state (`acquire`/`markSent`/
  `markFailed`); a re-submitted SENT token returns
  `{success, messageId:<original>, deduped:true}` (adopt, no second stanza);
  in-flight resubmission gets `409 code=DUPLICATE_IN_FLIGHT`. Laravel sends
  `wa_msg_<row_id>` (heal resends suffix `_h<heal_attempts>` since those are
  deliberate new stanzas), app sends `cref_<client_ref>`, forwards
  `fwd_<sha1>`, scheduled `sched_<id>`; the job maps
  `DUPLICATE_IN_FLIGHT → THROTTLE:30` (release+adopt). Mirrored to
  `/var/www/Wavixa` job (additive only — its older flow kept).
- **check-number false-negatives.** The job's pre-check digit-stripped
  `@lid` destinations and queried the LID id as a phone → false "غير مسجل"
  killed every healed LID resend. Skipped unless the dest is a real
  `@s.whatsapp.net`/bare-number PN.
- **root cron poisons logs** — fixed at source: crontab now runs
  `runuser -u www-data -- php artisan schedule:run` for all three projects;
  today's log + `bootstrap/cache/config.php` re-owned to www-data.

The ONLY engine tree on disk is `/var/www/Wavixa/whatsapp-engine` (git-tracked
in the Wavixa repo) — the old `/var/www/WavixaCRM/whatsapp-engine` clone no
longer exists, despite the note in `/var/www/Wavixa/AGENTS.md`.

## Authoritative send state machine — root-cause rebuild (2026-12-14)

> **🚫 FROZEN — owner order (2026-12-15): this pipeline is VERIFIED in
> production. Do not "improve" it.** Specifically NEVER: (a) attach
> `<device-identity>` to non-`pkmsg` stanzas — guarded by
> `whatsapp-engine/tests/unit/api.test.ts`; (b) auto-resend a row by
> NULLing `message_id` or minting a new stanza — retries MUST reuse the
> same row + same `idempotency_key` (`POST /messages/{id}/retry`,
> `cref_*`/`wa_msg_*` keys); (c) mark timeout/ambiguous sends `failed` or
> resend them — reconcile via the engine token lookup first; (d) let a
> `message-sent` webhook downgrade `delivered`/`read` or promote
> `phone_echo` rows via cumulative receipts; (e) scope stuck-send healing
> by `message_id` prefix (`3EB0%` matched SuqLive/Baileys — cross-account
> leak). If a change is truly needed, run the engine vitest suite first
> and keep the tick semantics (🕐 queued · ⏳ ambiguous · ✓ sent · ✓✓
> delivered/read · ✗ failed+reason) truthful.

The 12-13 fixes were still patches over 4 uncoordinated state machines
(mobile optimistic UI, Laravel rows, engine IdempotencyManager, real WA
protocol). 2026-12-14 rebuilt the pipeline end-to-end. Read this BEFORE
touching any send/status code:

- **`<device-identity>` is pkmsg-ONLY again.** Commit 2bb7441 (12-06) had
  attached it to plain `msg` stanzas → WA silently dropped them at the
  recipient + on our own linked devices (`:87`/`:0`) while still ACKing →
  35–55% of app sends stuck on single ✓, agents re-sent from WA →
  duplicates. `WaClient.ts` now includes it only on `type==='pkmsg'`.
- **`getGroupMetadata` preserves full JIDs** (`215998300987565:0@lid` keeps
  the `:0@lid` device+domain). The old `split(':')[0]` stripped it →
  `getDeviceList` sent bare digits → 25s usync timeout ×2 = ~50s per group
  send → mobile 30s timeout showed fake "فشل" while the send continued →
  duplicate stanzas on Retry. Also retry-receipts in groups no longer
  force-rebuild working 1:1 Signal sessions (`injectE2ESessions` without
  `force` on first attempt).
- **Status enum is now truthful:** `queued → processing → sent → delivered
  → read`, plus `ambiguous` (HTTP timeout — stanza MAY have gone out; NEVER
  auto-resend these) and `failed` (permanent, real `error_message`).
  Forward-only transitions enforced in `WhatsAppWebhookController` — a late
  `message-sent` can no longer downgrade `delivered/read`, and cumulative
  receipts only promote rows with `origin IN (crm_*, api_*)` (never
  phone_echo rows, which made dead sends show ✓✓ blue).
- **`whatsapp_messages.idempotency_key` + `origin` columns** (migration
  2026_12_14_160000). Keys: `cref_<client_ref>` (app sends — server adopts
  retries as same-row), `wa_msg_<id>` (queued/job sends), `fwd_*`, `sched_*`,
  `media_*`. Origin: `crm_human|crm_bot|crm_campaign|crm_scheduled|
  phone_echo|incoming|api_*`. `unique(session_id, idempotency_key)` blocks
  twin rows at the DB level.
- **`whatsapp_send_attempts` ledger** — every engine HTTP attempt is a row
  (token, attempt_no, http_status, engine_code, duration_ms, outcome).
  `WhatsAppSendAttempt::start/finish`. This is the audit trail — check it
  first when "a message didn't go".
- **`WhatsAppEngineReconciler`** (`app/Services/`) is the single authority
  for ambiguous sends: asks engine `GET /internal/idempotency/:session/:token`
  (new endpoint) whether the token reached `sent`; promotes/merges rows
  (`promoteSentRow` handles the webhook-echo twin), rebroadcasts truth,
  emits `message.status` with `items[]` + `error_message`.
- **`SendWhatsAppMessageJob` rewritten:** claims token `wa_msg_<id>` first;
  409 `DUPLICATE_IN_FLIGHT` → `THROTTLE:30` release (NOT a failure);
  `SEND_AMBIGUOUS`/timeout → status `ambiguous` + reconcile, never retry;
  real permanent errors → `failed` + `error_message`; `phone_echo` origin
  rows return early (never re-sent by jobs — this was the :86 leak).
- **`HealStuckWhatsAppSends` rewritten (222 lines):** NO MORE
  `message_id LIKE '3EB0%'` scope (that hijacked SuqLive/Baileys rows), NO
  auto-resend via `message_id=NULL`+redispatch (the duplicate factory).
  Now: stale `processing`/`ambiguous` → reconcile via engine token lookup;
  `sent` >24h undelivered → `failed` with real reason; peer-reset only for
  pre-send decrypt-stale hints.
- **Retry is same-row now:** `POST /api/crm/messages/{id}/retry` reuses the
  existing row + same `idempotency_key` — no second stanza possible.
  Mobile `handleRetryMessage` calls it for server rows; optimistic temp
  rows resend with the SAME `client_ref` (server dedupes via `cref_`).
- **Timeout budget aligned:** mobile send call 80s, web `crm.sendMessage`
  80s, `sendMedia` 180s, Laravel `engineClient` 120s, workers
  `--timeout=120`. Any mismatch = "failed while actually sent".
- **UI ticks are truthful** (mobile `MessageBubble`/`ChatListItem`,
  web `CrmChat`/`AdminChats`): pending/queued/processing/retrying → 🕐,
  ambiguous → ⏳ amber "جاري التأكد" (tap = manual reconcile), sent → ✓,
  delivered → ✓✓ gray, read → ✓✓ blue, failed → ✗ red + `error_message`
  + retry. 409 responses keep the 🕐 instead of showing fake failure.
- **`crm:check-alerts` SLA hooks:** pending>60s ratio >10%, processing
  >3min, reconnect churn → `crm_alerts` + push.
- Engine `fromMe echo stanza` info-log left in `WaClient.ts` on purpose —
  it catches `:86` SuqLive echoes with full LID JIDs for forensics.

Post-deploy numbers: stuck-on-sent dropped from ~35–55% to 0 (one still-
`sent` row is a genuine in-flight echo); 76% delivered ≤10s vs 48% before.

## Group revokes/edits + forward reconnect retries (2026-12-28)

- **Group protocol stanzas need the top-level `edit` attribute too.** Pairwise
  revokes/edits already carried `edit='7'/'1'`; the sender-key group path did
  not, so phones decrypted the protocolMessage but ignored it — «حذف عند
  الجميع» in groups showed the CRM anti-delete banner while the original
  bubble stayed visible in real WhatsApp. `protocolEditAttribute()` in
  `WaClient.ts` now feeds BOTH paths; keep the unit assertions in
  `whatsapp-engine/tests/unit/api.test.ts` intact.
- **Forward retries are allowed only for a proven pre-send rejection.**
  Engine send now returns `code=SESSION_NOT_CONNECTED` on its early 409
  (before idempotency acquisition). `forwardToConversation` auto-queues
  `RetryCrmForwardJob` ONLY when that 409 says CONNECTING/RECONNECTING/
  AUTHENTICATING; every hop reuses the same row and `fwd_*` key, capped at 6
  delayed hops (`payload.forward_retry_count`). Timeouts, `CONNECTION_LOST`,
  and ambiguous rows are NEVER auto-retried. The row shows `retrying` (clock)
  until the replay succeeds or the cap marks it failed.
- Manual `POST /messages/{id}/retry` now preserves `is_forwarded` as the
  engine `forwarded` flag — otherwise a retried forward lost WhatsApp's
  «Forwarded» label.
- Mobile forward success accounting is per (message,target) pair: one
  successful sibling no longer hides other failed messages in a multi-select
  forward. Server-side `client_ref` responses are cached only when at least
  one target was accepted — caching a total failure used to swallow the
  user's immediate retry for 120s even though the fwd_* row/key dedupe already
  made that retry safe.

## Cross-account send bug — heal clones leaked via owner's number (2026-12-12)

Symptom: owner's own WhatsApp (01024520482, session 19) emitted dozens of
"حالة الطلب / ليدك طلب توصيل" store notifications to pharmacy couriers all
night — messages he never sent.

- **Origin**: SuqLive's OWN WhatsApp sender is a second linked device on the
  pharmacy number (201154465554, user 158) — running since 2026-10-22. Its
  sends arrive as `fromMe` echoes and are stored as ordinary outgoing rows
  (no `queued_at`, no `job_id`).
- **Amplifier**: `whatsapp:heal-stuck-sends` treated those echo rows as
  stuck CRM sends and re-queued them (old code cloned rows → `healed_from`
  payload; current code re-queues same-row → `heal_attempts` payload).
- **Leak**: `SendWhatsAppMessageJob` resolved a missing `session_id` with
  `WhatsAppSession::where('status','connected')->first()` — GLOBAL, no
  user filter — and stamped the chosen session on the row. User-158 rows
  drained through session 19 (the owner's number). 42 cross-account sends
  in 3 days.
- **Fixes shipped**: job fallback now scoped `where('user_id', …)` +
  rejects a `session_id` owned by a different account (mirrored in
  `/var/www/Wavixa` job); healer query now requires
  `queued_at IS NOT NULL` (echoes never have one — only CRM-queued sends
  do). ~40 in-flight clone rows were failed to stop the live flood.
- If "رسايل بتطلع من رقمي من غير ما ابعتها" returns, check
  `whatsapp_messages` for `direction=outgoing` rows with `payload` like
  `%heal%` or `session_id` pointing at another user's number.

## Message rows are ACCOUNT-scoped, never user-scoped (2026-12-01)

`whatsapp_messages` dedupe key = the WhatsApp **account** (all
`whatsapp_sessions` rows bound to one phone number + legacy
`session_id IS NULL` rows), NOT `user_id`. Two of the owner's devices in the
same group each receive every stanza once — under the old
`(user_id, message_id)` upsert the LAST webhook stole the single row into
ITS session's conversation, leaving the sibling conversation's
`last_message` preview pointing at a message it no longer held (visible in
the chat list, empty inside — the 2026-12 "مفيش أقل من" bug on conv
5130↔6642, user 158, sessions 20/23). Serial deliveries steal; truly
concurrent ones double-insert (no unique index on message_id).

All `message_id` lookups/upserts in `WhatsAppWebhookController` (both
backends — keep in sync with `/var/www/Wavixa`) go through
`scopeToAccount()` / `upsertMessageForAccount()`: messageReceived,
historySync, messageSent, receipt updates, reactions, media, edits,
revokes. Any NEW path writing or matching rows by `message_id` must use
the same scope. Orphaned previews on the 154 duplicated (user_id,
contact_jid) conversations were re-synced from each conv's own newest row
(34 rows corrected).

## Conversation search is global + digitless-JID guard (2026-11-30)

- `GET /api/crm/conversations?search=…` ignores the active tab's scope for
  BOTH roles: agents get 1:1 + group + resolved matches (still minus
  archived and colleague-held via `applyAgentVisibility`); owners get every
  matching thread — `session_id`, `unread_only` and `archived` stay honored.
  The web `inScope()` in `CrmChat.vue` mirrors this: while `searchQuery` is
  non-empty it local-matches the query instead of applying tab rules, so
  realtime pushes can't evict or inject rows mid-search.
- Agent "جروبات" tab lists EVERY open group — the old client-side
  `unread_count > 0` gate contradicted the backend's collaborative-groups
  contract and hid any group an agent had just forwarded into (forwards set
  unread to 0). Web `doForward` also jumps to the groups tab when all
  targets are groups the current tab would hide, plus shows a toast on
  success (there was no confirmation at all before).
- `startConversation` rejects `phone` with <8 digits — the new-chat field
  doubles as a name search, and a bare name used to mint a conversation
  with `contact_jid='@s.whatsapp.net'` whose sends got engine-acked yet
  reached nobody (conv 8150 "dr marina" is the live example — dead row,
  safe to delete). `sendMessage`/`forwardToConversation` likewise refuse
  dest JIDs without a digits user part (`^\d+@`) with a 422/'عنوان غير صالح'.

## Global media library (2026-11-28) — mobile app

WhatsApp's "Media, links and docs" sheet, but across ALL conversations.
Entry point: ThreeDotMenu → "مكتبة الوسائط" → `MediaLibraryScreen` overlay in
`src/app/index.tsx` (same overlay pattern as Starred/Stats — not a route).

- **API:** `GET /api/crm/media-library?kind=media|docs|links&before_id=N&limit=N`
  (`CrmController::getMediaLibrary`). `media` = image+video+sticker,
  `docs` = document+audio+voice+ptt, `links` = bodies/captions containing a
  URL. Same scoping as starred-messages (`getAllowedSessionIds` +
  `applyAgentVisibility`); group senders resolved via `labelGroupSenders`
  per conversation found in the page. Cursor = (timestamp,id) tuple like
  getMessages — history-sync ids can run opposite to time.
- **Attribution shown on every item:** incoming → `sender_name`/contact;
  outgoing + `sent_by` → employee name; outgoing without → "واتساب" (sent
  from the phone app, same rule as the bubble's 'من الواتساب' label).
- **Screen:** `mobile/src/screens/MediaLibraryScreen.tsx` — 3 tabs (وسائط
  grid / مستندات cards / روابط cards), day-section headers, swipe between
  tabs (manual-activation Pan like the chat list scope tabs), pull-refresh,
  infinite scroll via `before_id`. Hidden panes stay mounted via
  `display:none` so pages don't refetch on tab switch.
- **Cells/rows match the in-chat look:** image thumbs via `mediaSrc`, video
  posters via `videoThumbSrc` + duration pill, doc cards reuse `docInfo`
  colors, audio rows purple icon. Tap grid cell → `MediaViewerModal` pager
  over the whole loaded library (header shows "sender • chat", plus an
  `onOpenItemContext` chatbox button that jumps into the owning chat at
  that message). Long-press or the chat glyph on a row → opens the
  conversation at that message (`around_id` focus jump, same as
  starred-messages rows).
- **Multi-select actions:** long-press toggles selection mode — header
  swaps to a WhatsApp-style action bar (forward via existing
  `ForwardModal` bulk path `messages[]` + `message={null}`; download to
  gallery via `fetchToCache` → `MediaLibrary.saveToLibraryAsync`; external
  share via `react-native-share` `Share.open({urls[]})` multi-send —
  community package, autolinks via expo autolinking, NO config plugin
  needed because we only use the generic chooser; link-only selections
  share their URLs as text). Selection state lives at screen level so it
  survives tab switches; items are resolved from a per-kind ref each pane
  pushes via `onItems`.
- `MediaLibraryItem extends Message` in `types/crm.ts`; service:
  `chatService.getMediaLibrary`.
- **Speed (2026-12-19): two stacked fixes.** (1) The endpoint pages
  newest-first across ALL conversations but `whatsapp_messages` had NO
  `timestamp` index — MySQL filtered by `message_type` then filesorted
  ~70k rows per page (media 924ms, links 2140ms warm; multi-second cold).
  Migration `2026_12_19_000001_add_timestamp_index_to_whatsapp_messages`
  adds `wa_msgs_ts_id (timestamp, id)` → backward index scan, stop after
  `limit` matches: media 39ms / links 98ms at the query level, ~105-166ms
  end-to-end HTTP. (2) `MediaLibraryScreen`'s `useLibraryData` now caches
  each kind's first page in localDb kv (`library_cache_<kind>`) and paints
  it synchronously at mount before the network refresh — the screen
  unmounts on close, so without this every open showed a full spinner.
  localDb is wiped on owner change so per-user visibility stays correct.

## Message geo-origin feature (2026-11-27)

Sender location is derived in three tiers (WhatsApp/Messenger/Telegram never
transmit sender IP or GPS — nothing more precise is available automatically):

1. **`whatsapp_messages.sender_country`** — ISO alpha-2 inferred from the
   sender's international phone prefix via `App\Services\GeoLocator`.
   Set at ingest in `WhatsAppWebhookController::messageReceived` and
   `historySync`. LID senders (`@lid`) must NOT be inferred — their digits
   are not phone numbers and mis-map to countries (e.g. `40…` → RO). Only
   real PN sources are passed in.
2. **`whatsapp_messages.latitude/longitude`** — shared location pins. The
   engine forwards `latitude`/`longitude` fields on `message-received`
   payloads and history-sync messages (`type=location`); the body
   `lat,lng` text is the fallback parser input.
3. **`whatsapp_conversations.business_*`** — the contact's published
   WhatsApp Business profile (address + pin) via engine
   `POST /internal/business-profile` → `WaClient.getBusinessProfile()`
   (`w:biz` IQ). Only WhatsApp Business accounts return data; personal
   accounts return `profile: null`. Dispatched as
   `FetchBusinessProfileJob` per new 1:1 incoming message while
   `business_profile_attempts < 5`; `business_profile_checked_at` =
   "query completed". Manual re-pull:
   `POST /api/crm/conversations/{id}/refresh-business-profile`.

Stats: `GET /api/crm/message-origins?days=N` (by_country / located / pins).
Page: `/crm/locations` (`CrmLocations.vue`, owner-only).

Backfill: `php artisan crm:geo-backfill [--with-profiles] [--limit=N]` —
stamps existing rows and optionally queues profile pulls (2s-staggered).

## Mobile app self-update (2026-11-27) — no more manual APK sideloads

**Owner rule (2026-11-30): never build or publish an APK unless explicitly
asked in that session.** Code changes are fine; the release script is not.

In-app force-update for the employee app (Android). NOT expo-updates — that
module stays disabled (`expo.modules.updates.ENABLED=false` in the manifest).

- **Release (the normal flow):** `bash mobile/scripts/release-apk.sh
  [--notes="…"] [--name X.Y.Z] [--optional]`. Builds
  `android/app/build/outputs/apk/release/app-universal-release.apk` with
  gradle (JAVA_HOME=/opt/jdk-17.0.21.1+2 — not on PATH by default), stages it
  as `apk/wavixa-v<vc>-<name>.apk`, publishes, then auto-bumps
  `android/version.properties` (VERSION_CODE +1, patch +1) which
  `app/build.gradle` reads — versions never collide and need no manual edits.
- **ABI splits (2026-12-05):** gradle `splits.abi` emits
  `app-arm64-v8a-release.apk` (~50MB, ~2.6× lighter than universal) next to
  the universal build. The script stages it as
  `apk/wavixa-v<vc>-<name>-arm64.apk` (old-version siblings are deleted at
  stage time). `crm:apk-publish` validates the sibling's package+vc via aapt
  BEFORE copying anything (a mismatched stray file fails the publish).
  `wavixa-latest.apk`/`carebot-latest.apk` STAY on universal — manual links
  can't self-select ABI and non-arm64 devices exist in the fleet (hit live
  12-05: a phone running 32-bit userspace failed the arm64 install with
  "app isn't compatible"). arm64 is only served via `apk_url_arm64`, which
  the app picks after checking Device.supportedCpuArchitectures itself.
  `GET /api/app-release/latest` exposes `apk_url_arm64`/`size_bytes_arm64`/
  `sha256_arm64` when the sibling exists (sha cached 24h); appUpdate picks it
  when `Device.supportedCpuArchitectures` includes an `arm64*` entry.
- **App-side installer fixes (vc29):** APKs download to `Paths.document`
  (NOT cache — OS cache eviction mid-install was killing the installer
  window on low-storage phones), `launchInstaller` drops
  FLAG_ACTIVITY_NEW_TASK so the install window lives on our task (separate
  task = OEM cleaners could reap it alone → "dialog disappears"), stale
  `wavixa-v*.apk` files are reaped in document+cache, and the
  unknown-sources auto-fallback sets `wentToSettingsRef` so returning from
  settings resumes the install without a second tap.
- **Publish (standalone, when the APK is already on the server):**
  `php artisan crm:apk-publish <path-to.apk> [--notes="…"] [--optional] [--force]`
  in `backend/`. Reads package/versionCode/versionName from the APK binary via
  `aapt dump badging` (`/opt/android-sdk/build-tools/37.0.0/aapt`), copies the
  file into `/var/www/WavixaCRM/apk/` (nginx `location ^~ /apk/` → direct
  `https://crm.wavixa.net/apk/<file>` downloads), refreshes the
  `wavixa-latest.apk`/`carebot-latest.apk` pointers, inserts an `app_releases`
  row, then broadcasts `app.update` on `private-crm.{ownerId}` for every owner
  → signed-in phones wall themselves within a second.
- **Check:** public `GET /api/app-release/latest` (`AppReleaseController`,
  `throttle:public` — must work pre-login). App compares its
  `Application.nativeBuildVersion` (versionCode) — never versionName.
- **App side:** `UpdateGate` (`mobile/src/components/UpdateGate.tsx`, mounted
  in `_layout.tsx`) checks on launch / AppState-active / 5-min timer /
  `app.update` realtime event (15s min between checks). `services/appUpdate.ts`
  downloads via `File.createDownloadTask` to `Paths.cache`, verifies
  size+sha256, then fires `ACTION_VIEW` on `file.contentUri`
  (expo-file-system's own FileProvider) → system installer. Requires
  `REQUEST_INSTALL_PACKAGES` (in AndroidManifest + app.json
  android.permissions). Since vc23 there is NO blocking wall — the APK
  downloads silently in the background, then a top banner ("تحديث X جاهز —
  ثبّت / ×") appears; × snoozes it for 30 min (REMIND_MS), a newer release
  resets the snooze. If "install unknown apps" is off the banner deep-links
  to `MANAGE_UNKNOWN_APP_SOURCES` and auto-resumes the installer ONCE on
  return (`wentToSettingsRef` — a blind auto-resume on every foreground
  traps the app in an intent loop: settings pops back up by itself, seen
  live 12-02). Downloads retry with a 60s cooldown on failure.
- Android cannot fully silently self-update (needs device-owner/root/Play
  Store) — the user taps "update" once in the system dialog; everything else
  is automatic, no browser involved.
- Old builds without the gate (≤ vc6) ignore the system — the first gated
  build still ships manually once; every release after that self-installs.

### Push sound gotcha (2026-11-30, updated 2026-12-16) — channel v4

Android notification-channel sound is **immutable once created** and must
reference a `res/raw/<name>` resource — `assets/` files are invisible to
the OS. `wavixa_messages_v2` shipped pointing at `notify_tone` while only
`notify_ding.wav`/`ringtone.wav` were in `res/raw` → silent channel locked
on every install. Now on `wavixa_messages_v4` (CHANNEL_ID in
`mobile/src/services/notifications.ts` MUST stay in sync with the two
`channel_id` literals in `backend/app/Services/ExpoPushService.php`) with
**no `sound` option** — maps to `Settings.System.DEFAULT_NOTIFICATION_URI`,
the phone's normal tone. Any future sound change needs a NEW channel id
in both places — same trap as v1→v2.

2026-12-16 rework (owner request): `notify_tone.wav` is GONE — deleted from
assets, `app.json` sounds, the in-app `notifySound.ts` player (now chat-
only `chat_incoming.wav`), and the FCM payloads (Android `sound` removed,
APNs `'default'`). The foreground `setNotificationHandler` no longer
swallows message pushes — it posts the real tray banner (`shouldShowBanner
/List/PlaySound: true`) so notifications arrive while the app is open;
SILENT only for a stale-account `user_id` or the currently-open
conversation (`setActiveConversationId` from index.tsx — the in-chat tone
covers it). `callPush.ts handleMessagePushData` returns early when
`AppState === 'active'` BEFORE `dropOsCopy` — the handler-posted banner
must not be stripped (a Notifee card on top would double-notify).

Also: `ExpoPushService::notifyIncoming` buffers expanded lines in the DB
cache — that `cache` table deadlocks under webhook bursts; keep the buffer
in its own try/catch or a lost lock loses the push (happened 5× on 11-30).
The app re-registers its FCM token via `addPushTokenListener` — FCM
rotates silently, without it pushes 404 until the next cold start.

## Phone-side conv flags sync ONE WAY in historySync (2026-12-03)

`is_pinned` and `archived_at` are CRM-local flags (`pinConversation`/
`archiveConversation` only touch the DB — WhatsApp never sees them). The
history-sync `Conversation.pinned`/`archived` fields are PHONE truth: a
`false` there must NEVER clear the CRM flag — apply them set-only
(`!empty()` → true). Before this, `isset()` applied `pinned:false` on
every chunk, so `ReconcileSessionUnreadJob`'s on-demand pulls (any chat
with unread>0, dispatched per chat-list poll, 10min-throttled) wiped CRM
pins the moment a message landed. Real phone-side pin/archive changes
flow through the app-state mutation events `chatPinned`/`chatArchived` —
those stay two-way.

## Incoming-call push is a full-screen intent — dedupe or it relaunches the app (2026-12-06)

Every `call.incoming` FCM → notifee `fullScreenAction` — each display pops the
app over whatever the user was doing, even fully exited ("بيفتح لوحده").
One ring can be signalled 3× (WALOG line + 10s `WAWebCallCollection` probe +
peer-resolve re-notify at bridge.js ~line 825). Dedupe at all three layers:

- **Bridge** (`/var/www/Wavixa/whatsapp-callbridge/bridge.js`): stale
  `pendingOffers` entries stop being "fresh" but never hit the offer-gone
  branch → `callState='incoming'` stuck forever → every app
  `syncFromBridge()` re-rings. The 10s interval now sweeps `incoming`
  >75s → `idle` (`incoming-timeout`), and `/state` exposes `incomingSince`
  so `callService.syncFromBridge()` refuses to hydrate a ring >75s old.
- **Backend** (`CrmCallController::pushIncomingCall`): `Cache::add(
  callpush_in_{session}_{peer}, 1, 75)` — one FCM per ringing call.
- **App** (`callPush.ts`): `getDisplayedNotifications()` + persisted
  `wavixa_call_ring` `{peer, ts}` (90s window — outlives the bridge's
  90s fresh-offer window). `dismissCallNotification()` clears the key so a
  post-`call.end` redial still rings.

Restart `wavixa-callbridge.service` + `wavixa-callbridge@<phone>.service`
after touching bridge.js — each runs its own Puppeteer WA session.

**UPDATE 2026-12-20 — calls now ride the engine, not the bridge.** The
Puppeteer bridge services are stopped+disabled; offers/state come from
`@zapo-js/voip` inside whatsapp-engine (`src/voip/WaVoipAdapter.ts`) and hit
the same `/api/crm/call/event` endpoint in the same shape, so everything
above (dedupe layers, full-screen push, ring guards) is unchanged. zapo
itself times out an unanswered ring (~45s), so the bridge's 75s sweeper no
longer exists server-side — the app's `incomingSince` guard still applies.
`CrmCallController` pins `callring_user_<uid>` -> session for 30min when the
ring push fires so an AGENT's state/answer/hangup resolve to the session
that actually rang, not the fallback default number.

## Queue worker must be restarted after code changes

`wavixa-crm-queue.service` is a LONG-RUNNING `queue:work` daemon — PHP keeps
every already-loaded class in memory forever. After adding a job OR new
model columns: `systemctl restart wavixa-crm-queue`, or the stale in-memory
model silently DROPS new `$fillable` keys in `update()` calls (jobs report
DONE, rows never change — no error anywhere). Burned once (2026-11-27):
~200 business-profile jobs completed "successfully" while writing nothing.

Same rule applies to `wavixa-queue.service` on the main platform.

## Root cron poisons www-data writes — log ownership gotcha (2026-12-08)

Root's crontab runs `php artisan schedule:run` every minute, so the FIRST
writer of each `storage/logs/laravel-YYYY-MM-DD.log` is root — the file is
created root:root 0644 and php-fpm (www-data) can't append. Any request
that hits `Log::` then throws "Unable to open stream" INSIDE the response
path → generic `500 Server error` even though the work already succeeded
(2026-12-08: forwards were delivered AND logged as `500` → the app showed
"فشل" and users retried → duplicate forwards). Symptom signature: 500s
that still complete server-side + 500 bursts on `message-received`.
Permanent fix applied: `permission => 0666` on the `single`+`daily`
channels in `config/logging.php` (BOTH backends — keep in sync), a
try/catch around `Log::warning` in `PerformanceMonitoring`, and
`chown -R www-data:www-data backend/storage` (root cron had also claimed
`storage/app/avatars`, `firebase`, `backups`, `apk-release.json`). If
scheduled commands ever create NEW files outside `storage/logs` at
request-time paths, chown them too — or move schedule:run to www-data.

## Engine location

`wavixa-engine.service` runs `/var/www/Wavixa/whatsapp-engine/dist/index.js`.
After engine changes: `npm run build` there, then
`systemctl restart wavixa-engine`. CRM webhooks arrive on
`http://127.0.0.1:8088/api` (loopback, `wavixa-internal` vhost).

## Pinned convs + send-side reopen (2026-12-06)

- `getConversations`: `is_pinned` rows bypass the chats/groups tab split in
  BOTH the agent pool and the owner 'chats' scope — a pinned group sits on
  top of the main list like WhatsApp instead of hiding under the
  «المجموعات» chip. On the OWNER's 'chats' scope a pin also survives
  `resolved_at` — the row shows on top with its «✓ مكتمل» badge (agents
  keep the strict resolved exclusion: their pool is workflow-driven).
  Archive/snooze still hide pinned chats — an explicit hide beats the pin.
- **Pin order is FROZEN (2026-12-16, owner request).** `pinned_at` (new
  column, seeded `= last_message_at` so existing pins kept their order)
  anchors a chat's slot in the pinned block; `getConversations` orders
  `is_pinned DESC → CASE WHEN is_pinned THEN COALESCE(pinned_at,
  created_at) ELSE last_message_at END DESC → id DESC` (waiting/snoozed
  scopes untouched). Set it everywhere a pin can land:
  `CrmController::pinConversation`, webhook `chatPinned` (pin/unpin),
  historySync's set-only pin apply (only when `pinned_at` is still NULL —
  replays must not re-stamp), and `WhatsAppLidResolver` twin merge
  (survivor inherits the twin's pin time). The mobile
  `sortConversations`/`handleTogglePin` and `CrmChat.vue` upsert/pinConv
  comparators mirror it — never re-sort pinned rows by `last_message_at`.
- `sendMessage`/`sendMedia`/`forwardToConversation` merge
  `humanSendReopenPatch()` into the conversation update: a CRM human send
  reopens a resolved chat AND re-pools it (`resolved_at/resolved_by/
  assigned_agent_id/assigned_at` → null), mirroring the webhook's
  phone-side reopen. The webhook itself still skips stored-`message_id`
  echoes (campaign protection) — so the send path is the only place CRM
  sends can reopen. Agents were already covered via `attemptClaim`
  (claim-as-mine); this mainly fixed owner sends, which used to leave the
  chat invisible in «الشاتات» forever.

## Per-user «تميّز بصورة» — custom chat avatar (2026-12-16)

A long-press menu pick replaces a contact's profile picture for the picking
user ONLY — it must render byte-for-byte like a real avatar (owner's rule:
«ما احس باى حاجه كانها صوره البروفايل» — no badge/marker ever).

- `crm_conversation_custom_avatars (conversation_id, user_id, image_path)`
  mirrors the `crm_conversation_mutes` shape — set/remove fans out to every
  session/LID twin row; `WhatsAppLidResolver::mergeConversationInto`
  re-points rows (survivor's pick wins on collision).
- **Serving is the key trick:** `streamAvatar` (`/api/crm/avatar/{id}`)
  looks up the user's custom path BY `contact_jid` and serves it before the
  normal local/CDN fallback — so EVERY existing avatar render (mobile
  `ChatAvatar`, chat header, peek modal, web `avatarSrc`) shows it with
  zero rendering changes.
- `setConversationAvatar` normalizes the pick through GD to a 320²
  center-cropped jpeg at `storage/app/avatars/custom/{user_id}/{sha1(jid)}-{time()}.jpg`.
  The timestamp makes the path itself the cache-buster: re-picking the same
  image still changes the `custom_avatar` marker that mobile `avatarSrc`
  hashes into `?v=` (and the web `<img>` `v=` param). Old files are
  unlinked on re-pick/remove.
- `getConversations` exposes `custom_avatar` via the same
  contact_jid-join addSelect as `is_muted`. Mobile
  `convRowChanged` must diff `custom_avatar` (and `contact_avatar`) or the
  memoized row keeps the stale picture on poll.
- Mobile: «تميّز بصورة»/«تغيير صورة التمييز» + «إزالة صورة التمييز» rows in
  `ChatContextMenuModal`; `expo-image-picker` square crop; upload via
  `chatService.setConversationAvatar` (multipart `avatar` field); removal
  via `DELETE /crm/conversations/{id}/custom-avatar`. Needs an APK build
  to reach devices.
- **Stamped-attribute gotcha (burned live 2026-12-16):** `getMessages` stamps
  `$conversation->custom_avatar` so the room header shares the `?v=` marker —
  but a stamped attribute stays DIRTY, so every `->update()` on that model
  tried to persist the phantom column → `1054 Unknown column` → the endpoint
  500'd for ANY chat with `unread_count>0` (or agent claim/transfer-ack) while
  `peek`/read chats passed. Symptom: room frozen on cached thread + unread
  badge never clearing. Fix: `$conversation->syncOriginalAttribute('custom_avatar')`
  right after stamping — never stamp a pseudo-column on an Eloquent model that
  gets `->update()`/`->save()`d later in the same request.

## Chat-list selection UX + bulk avatar (2026-12-16)

- **Long-press enters selection directly** — the context menu moved to the
  ⋮ overflow in the top selection bar (replaces `Header` while
  `selectionMode`), same pattern as message multi-select. The menu is also
  still reachable per-chat via the swipe «المزيد» action.
- `ChatContextMenuModal` takes `conversations[]`; bulk semantics are
  all-or-nothing (`every()` for pin/archive state; remove-avatar shows when
  ANY selected row has `custom_avatar`). Single-only rows (claim/transfer/
  resolve/snooze/notes/select-mode) hide in multi mode.
- **Bulk «تميّز بصورة»**: `POST /crm/conversations/custom-avatar`
  (`conversation_ids[]` + `avatar`) normalizes ONE file and points every
  selected conv's twin rows at it; `POST .../custom-avatar/remove` clears
  them. Files are refcount-GC'd (`gcCustomAvatarFiles` unlinks only paths
  no row still references — bulk paths may be shared).
- Performance contract: long-press is pure local state; bulk actions patch
  all convs in ONE `setConversations` pass + parallel `Promise.all`
  service calls; selection clears after each bulk action.

## WhatsApp message edits → `edited_at` (2026-12-16)

Phone-side edits arrive as `protocolMessage{key, editedMessage}` inside the
`message` stanza. Engine `WaClient.ts` peels `deviceSentMessage`/ephemeral/
view-once/`editedMessage` wrappers (PROTO_PEEL loop) to find it — own-phone
edits come wrapped, so a top-level-only lookup loses the stanza's target
key. `unwrapMessage` cannot be used for this (it consumes the edit payload
into `edited=true` but drops the protocolMessage node). Emit carries
`edited` + `editTargetId = protocol.key.id` → `message-received` →
`messageReceived` updates the ORIGINAL row's `message`/`edited_at` in place
(`message_id = editTargetId`), falling back to a stamped insert only when
the target row is unknown. Without `editTargetId` the same stanza becomes
a DUPLICATE bubble (rows 326106/305851 are that footprint). A stanza that
decrypts but never logs 'edit stanza received' died at decrypt — check
`!pt` path. History-sync re-delivers edited rows with the new body (upsert
overwrites `message`) and now also stamps `edited_at`.

## Reply-quote keys must use the WIRE identity, not `contact_jid` (2026-12-16)

Tapping a CRM-sent quote on the phone said "Couldn't find message" — the
phone resolves quotes by (stanzaId, participant, remoteJid) against its
stored MessageKey, and LID-migrated contacts are keyed under `@lid` even
though `contact_jid` keeps the PN form. `CrmController::buildReplyTo` now:

- `remoteJid` = `contact_jid`, but a PN JID is rewritten to its `@lid` via
  `whatsapp_lid_mappings` reverse-lookup when a mapping exists (i.e. the
  contact is migrated — the engine also sends `to=<lid>` for them).
- `participant` outgoing = our own **LID** for group or LID-keyed chats
  (`pn → lid` lookup on the session's own number), else `<pn>@s.whatsapp.net`.
- `participant` incoming = `$remoteJid` for 1:1 (author IS the remote
  party); for groups the sender JID rebuilt from `from` digits (≥15
  chars ⇒ `@lid`, else `@s.whatsapp.net`).
`message` rows have no `sender_lid` column — `from` is digits only; the
≥15-digit length test is how LID senders are detected.

## Resolved-chat reopen + orphan adoption (2026-11-30)

The "مكتمل" auto-reopen contract exists in THREE webhook paths — keep them
in sync:

- `messageReceived` clears `resolved_at`/`resolved_by` on ANY fresh traffic:
  incoming customer message, AND `fromMe` phone-side sends — but only when
  the `message_id` row doesn't already exist (a stored id = CRM/engine send;
  letting those reopen would empty the resolved tab on campaign echoes).
- `historySync` reopens when the chunk's newest message ts is strictly newer
  than `resolved_at` — never on now(), or replayed chunks would resurrect
  finished chats on every re-pair.
- Reopen RE-POOLS (2026-12-03): every reopen also clears
  `assigned_agent_id`/`assigned_at` — a chat the agent closed must return to
  the shared unassigned pool ("جديد/متاح"), not land back in their
  "محادثاتي". Keeping the assignment made closed chats reopen as "معايا"
  days later (auto-replies and phone-side sends included).
- `adoptOrphanedConversation()` runs in `messageReceived`, `messageSent` and
  `historySync`: a conv left with `session_id=NULL` by a deleted session
  (`archived_device_phone` = its number) is re-attached to the live session
  of the SAME number, or merged into the live twin when one already formed.
  Without it, resolved chats under a re-paired device can never resurface
  and new traffic forks context-free twin rows.

## Seller bot — catalog mirror, AI badge, human takeover (2026-12-03)

Three reliability systems live on top of the core bot:

- **Synced catalog (`seller_bot_products`)** — `crm:sync-bot-catalog` runs
  every 15 min (routes/console.php) for EVERY settings row with a
  `store_base_url` (disabled bots too, keeps the mirror warm). The store's
  `/api/bot/products?q=` is a strict phrase match — a bare `q=""` with a
  big limit returns the whole catalog (~31 rows on Trendat). Rows missing
  from a sync response are deleted (delisted products must stop selling).
  `SellerBotProduct::normalizeName()` is the shared Arabic normalizer
  (hamza/taa-marbuta/ya folding) — sync writes `name_search` with it and
  `SellerBotService::searchCachedCatalog()` + `matchProductByName()` use it
  on both sides, so «عرض 4 علب لاصقات» still resolves كنوكي (5920).
  `healItems($items, $products, $client, $settings)` — always pass the
  settings so the cached lookup runs before the live per-name fallback.
- **AI badge** — engine `sendWAMessage(…, sendOpts{aiLabel})` pushes a
  `<bot biz_bot='1'/>` stanza node (1:1 sends only — that's exactly how
  WhatsApp renders the "AI ✦" business-AI label). HTTP: `ai:true` on
  `/api/whatsapp/send-message`. Bot sends are tagged in
  `SellerBotService::sendText` (row `payload.ai`) + `sendInteractive`
  (`ai:true` on the POST) and `SendWhatsAppMessageJob::sendTextMessage`
  forwards `payload.ai` — any NEW bot send path must set the same flags.
- **Human takeover** — reuse `whatsapp_conversations.ai_disabled_until`
  (the seller bot already gates on it in `handleIncoming`). It is set by
  `WhatsAppWebhookController::pauseSellerBotForHumanReply` for
  `human_pause_minutes` (default 15, per-settings column) on ANY non-bot
  outgoing: `messageSent` when the engine didn't echo `autoReply`, and
  `messageReceived` fromMe stanzas whose `message_id` has no stored row
  (phone-app sends). Bot sends carry `autoReply:true` through the job/
  engine → echoed back in the webhook → they never self-pause. Each human
  message extends the window; expiry alone resumes the bot on the next
  customer text. `human_pause_minutes=0` disables the feature.
  2026-12-09: `notifyHandoffNeeded` also sets `ai_disabled_until` (+15m,
  not owner-locked) when the AI flags `handoff_needed` — the reply
  promises «خدمة العملاء هتكلمك», so the bot must not step back in.
  Prompt rule 9 («مش عارف أفضل من إجابة مخترعة») drives it: unknown /
  out-of-scope / explicit human request → honest "مش متاحة عندي" +
  `handoff_needed` + `mode=out_of_scope`. Mirrored in the MetaTest port
  (`/var/www/Wavixa`), which additionally WhatsApps the owner via
  `guard_exempt_phones[0]` since ExpoPush doesn't exist there.

## Mobile perf round (2026-12-14) — app "يقفل/يهنج لوحده" root causes

User report: the CareBot app self-closes/reopens, keyboard stutters,
everything lags. Four real causes, all fixed app-side (ship via next
`release-apk.sh`):

- **UpdateGate auto-download REMOVED.** Every published release used to
  trigger a silent ~131MB (now ~50MB arm64) background APK download on
  EVERY device, then `launchInstaller` killed/relaunched the app — with
  12 releases in 5 days that WAS the "يقفل لوحده". Now: banner announces
  the release, download starts ONLY on the "ثبّت" tap (tap-gated —
  `requestInstall`), dismiss/snooze allowed (`REMIND_MS` 30min). The
  update system itself is kept — it notifies, it never acts alone.
- **OOM kill source — stock RN `<Image>`.** Every URI image decoded a
  full-res bitmap that stayed resident while mounted; combined with the
  room FlatList's `removeClippedSubviews={false}` a media-heavy chat
  ballooned RAM until Android reaped the process. `expo-image` (view-size
  decode + disk/memory cache) now backs every URI image app-wide — 21
  files swapped (`MessageBubble` media + sender avatars, `ChatAvatar`,
  video posters, audio avatars, link previews, reply thumbs, status/
  media/contact viewers, wallpapers, screens). Local `require()` assets
  (CareBotLogo, SupportModal) and `ZoomableImage`'s `Animated.Image`
  (reanimated pinch-zoom) intentionally stayed on RN Image;
  `MediaComposerModal` keeps RN `Image.getSize` and renders via an
  `ExpoImage` alias (`contentFit="fill"` replaces `resizeMode="stretch"`).
  Room FlatList also got `removeClippedSubviews` + `windowSize` tuning.
- **Memo bomb fixed.** `MessageBubble` was memoized but received the WHOLE
  `conversation` object — every realtime patch (presence flip, unread
  bump) minted a new identity and repainted ALL mounted bubbles. Room now
  passes a stable `bubbleConversation` Pick(id, contact_jid,
  contact_avatar, session_id) — eslint-disable on the narrowed deps is
  intentional.
- **EmojiPanel mount-once.** Both dock paths (KeyboardSync + fallback)
  remounted the full emoji dataset+FlatList on every emoji↔keyboard
  toggle. `LazyEmojiPanel` latches mount on first open via the
  derived-state-in-render pattern (refs-in-render and setState-in-effect
  are both lint-banned here) and hides with `display:none` after.
- **Adaptive polls.** Room poll 4s→15s and list poll 6.5s→30s WHILE the
  realtime socket is `connected` (self-rescheduling setTimeout reading
  `realtime.getStatus()` via `onStatus` — falls straight back to the fast
  cadence on disconnect). Room now consumes the realtime `typing` event
  directly (backend payload gained `by` — the webhook already broadcast
  the event, mobile just never listened) and clears typing on a landed
  incoming message.
- **Backend:** `GET /crm/stats` was 6 separate COUNTs with
  `whereDate(created_at)` (DATE() wrap defeats the index on 315k rows) —
  now 2 grouped queries with a `created_at >=` range predicate, plus a
  new `resolved_conversations` field (agent-scoped = `resolved_by` self).
  `StatsScreen` calls it ONCE — it used to fire 3 full scoped
  `getConversations(per_page=1)` calls just for COUNTs.
- **Heartbeat telemetry.** `POST /api/app-release/ping` (public,
  throttle:public) upserts one `app_release_pings` row per `install_id`:
  version_code, device, sessions_count, session_started_at, uptime,
  last_ping. App pings on cold start + throttled (60s) foreground returns
  (`pingServer` in appUpdate.ts; install id = persisted AsyncStorage UUID).
  sessions_count climbing fast on one install = crash/restart loop in
  data — the signal we never had when users reported the self-closing.
- Routes re-cached after adding the ping route (`php artisan route:cache`
  — routes are now cached going forward; re-run after route edits).

## Media composer emoji stickers (2026-12-16)

`MediaComposerModal` gained the WhatsApp-style 4-icon toolbar (crop/rotate,
emoji, Aa text, pen) — the emoji tool was the missing piece. App-side:
`edit_spec.emojis[] = {emoji, x, y, sizeRatio, angle}` — draggable/pinch/
rotate stickers via RNGH (`runOnJS(true)` — no reanimated shared values in
that file), drag-to-trash zone at top-center also covers text overlays.

Server-side (`CrmMediaEditService`): there is NO emoji-capable font on the
box and Imagick has no pango coder — annotateImage can't draw emoji.
Instead `resolveEmojiPng()` composites a raster: codepoints (FE0F/FE0E
stripped) → Noto `png/128/emoji_u{cp}_{cp}.png` first, Twemoji
`72x72/{cp}-{cp}.png` fallback, both cached under
`storage/app/emoji_png/` (309 curated picker emojis pre-warmed; unknown
ones lazy-fetch from jsdelivr on first use and cache forever). Rotate =
`rotateImage` in DEGREES (spec ships radians — convert first). If the CDN
is unreachable the sticker silently skips but the image still sends.

## Chat keyboard "يقفل ويفتح لوحده" — root causes + fixes (2026-12-16)

Android only drops+reopens the IME when (a) a transient window steals
focus (toast/dialog/modal — IME auto-restores after) or (b) a synchronous
Fabric/Yoga commit lands MID-IME-transition and cancels it (documented in
ChatKeyboardSyncContainer). Fixes shipped:

- `ChatInputBar`: `Clipboard.hasImageAsync` reads are DEFERRED while the
  composer input is focused (inputFocusedRef) — the A13/OEM "pasted from
  clipboard" toast was dropping+restoring the keyboard on EVERY system
  clipboard write (`addClipboardListener`). Pending checks flush on blur.
- `ChatKeyboardSyncContainer`: `setEmojiDockHeight` setState now gated to
  emojiOpen || delta>56dp — suggestion-strip jitters (~40-56dp) fired a
  React relayout per toggle mid-typing (the 12dp guard was leftover).
- `handleToggleEmoji`: `focus()`/`Keyboard.dismiss()` moved OUT of the
  setEmojiOpen updater (double-invoke hazard).

Known unfixable-app-side: OEM IME focus blips (AppState churn documented
in fa525b5), Gboard/Samsung suggestion-window popups. Recurring-capable
foci left: `typing` row mount (in-flow, not absolute), CallScreen modal,
recMode≠off unmounts the TextInput (180ms hold on mic FAB is intentional
WA hold-to-record). If it recurs: log keyboard events + correlate.

## Signing key rotation + prebuild wipe (2026-12-18) — READ BEFORE ANY BUILD

**`expo prebuild` / `expo run:android` regenerates `mobile/android/` from
templates and DELETES every hand-placed file in it** — on 2026-12-18 it wiped
`upload.keystore` AND the custom `WaAttestation*.kt` native module (both
unrecoverable — `mobile/android/` is gitignored, no copies existed anywhere).

- **v47-and-older installs are signed with the LOST key** (cert SHA-256
  `cac77527…`); v48+ is signed with a NEW key (`e6f6328f…`). Android refuses
  cross-signature updates, so legacy devices CANNOT update in-place — they
  must uninstall + reinstall from https://crm.wavixa.net/apk/wavixa-latest.apk.
- **The canonical keystore now lives OUTSIDE the generated tree** at
  `/var/www/WavixaCRM/secure-keys/upload.keystore` (chmod 600, passwords in
  `android/app/build.gradle` signingConfigs.release — storePassword ==
  keyPassword because PKCS12 can't split them). `release-apk.sh` restores it
  into `android/app/` before every build and refuses to build if both copies
  are missing. NEVER store the only copy inside `android/` again. Back it up
  off-server too (owner's machine / password manager).
- **`WaAttestation` native module is gone** (WhatsApp-registration
  attestation). JS degrades gracefully (`waAttestationAvailable()` in
  `src/services/waRegister.ts` → feature silently off). Rebuilding it is a
  from-scratch research task, not a restore.
- expo-camera is patched via `patches/` + `buildFromSource` — see the camera
  note below.

## Camera pinch-zoom + tap-to-focus (2026-12-18) — expo-camera patch

expo-camera on Android has NO pinch gesture and NO tap-to-focus API, and SDK
58 consumes it as a prebuilt Maven AAR — source edits would be ignored.
Setup: `package.json → expo.autolinking.buildFromSource: ["expo-camera"]` +
`postinstall: patch-package` + `patches/expo-camera+58.0.14.patch`. The patch
adds native `ScaleGestureDetector` pinch (direct `cameraControl.setZoomRatio`)
and tap→`startFocusAndMetering` (AF+AE at the tapped point), emitting
`onZoomChange`/`onFocusPoint` view events. `CameraCaptureModal` renders the
WhatsApp-style zoom pill (real ratio ×N) and yellow corner-bracket focus box.
**These are native-only features: Metro/Expo Go can never deliver them —
testing requires a built APK.** If the patch ever stops applying (version
bump), regenerate with the same hunks against the new expo-camera source.

## Build & release rules — NO EXPO CLOUD, EVER (owner rule, 2026-12-18)

**NEVER build or publish an APK unless the owner explicitly asks**
(owner rule, 2026-12-19 — «ما ترفع apk غير لما اقول»). Finishing code
changes is NOT a reason to build: verify with `tsc`/`eslint`, report, and
WAIT for an explicit "ارفع apk"-style request before running
`release-apk.sh`. If a build is stopped mid-run, `version.properties` may
already have bumped — that's harmless, the next real build just continues
from it (the bump only "locks in" on a successful publish).

**We never upload anything to Expo** — no EAS Build, no `eas` CLI, no Expo
cloud services of any kind, no Expo Go dependence. ALL work happens on this
server. The one and only release flow:

```bash
cd /var/www/WavixaCRM/mobile
bash scripts/release-apk.sh --notes="<arabic summary of what changed>"
```

What it does, end to end (all local):

1. Restores `upload.keystore` from `/var/www/WavixaCRM/secure-keys/` into the
   generated `android/` tree if a prebuild wiped it (refuses to build otherwise).
2. `./gradlew assembleRelease` locally — `JAVA_HOME=/opt/jdk-17.0.21.1+2`
   (not on PATH by default; the script exports it).
3. Stages universal + arm64 + armv7 APKs into `/var/www/WavixaCRM/apk/` —
   served by nginx at `https://crm.wavixa.net/apk/`.
4. `php artisan crm:apk-publish` — marks the release (mandatory by default,
   `--optional` to soften) and walls older installs over the realtime channel
   + push notifications. Devices self-update in-app; there is NO Play Store
   and NO expo-updates (explicitly disabled in the manifest).
5. Auto-bumps `android/version.properties` (VERSION_CODE+1, patch+1) only
   after a successful publish.

Corollaries:

- **Native changes (Kotlin/patches/config) are ONLY testable in a built
  APK.** Metro/`expo start` ships JS alone — never waste time debugging a
  native feature "on expo".
- If `patches/` (patch-package) or native module sources change, a new APK
  build is the deployment — nothing else.
- Do not run `expo prebuild` / `expo run:android` casually — they regenerate
  `android/` and wipe hand-placed files (see the 2026-12-18 keystore note).

## System-following prefs — language + dark mode + groups default (2026-12-19)

Owner request: language and dark mode default to «حسب نظام الجهاز» (follow the
device), with explicit overrides still possible; «إظهار المجموعات ضمن الشاتات»
now defaults ON.

- **Language** (`services/i18n.ts`): stored value is a `LangPref` —
  'ar'/'en' explicit, `'system'` when nothing is stored (the default).
  `getLang()` still returns the RESOLVED 'ar'|'en' so every call site is
  unchanged; `getLangPref()` exposes the raw pref for pickers.
  `resolveSystemLang()` chain: lazy-`require('expo-localization')` (added
  dep + config plugin — needs a NEW binary; older binaries/dev clients lack
  the native module and fall through) → `I18nManager.getConstants()
  .localeIdentifier` → 'ar'. Non-Arabic device locales resolve to English.
  Resolution is per-cold-start — RN exposes no locale-change event, so a
  mid-session system-language flip applies on relaunch. Never static-import
  expo-localization (same lazy-native rule as expo-sqlite).
- **Dark mode** (`services/wallpaperPrefs.ts`): same pref pattern —
  'default'(light)/'waDark'(dark) explicit, `'system'` default resolving
  live via `Appearance.getColorScheme()`. The cache stores the PREF not the
  resolution, and a module-level `Appearance.addChangeListener` re-notifies
  subscribers so an OS theme flip restyles open screens in place.
  **`DARK_BY_DEFAULT` (sara@carebot.com) is gone** — she follows system like
  everyone; one manual toggle restores her dark if the OS is light.
- **UI**: `LanguagePickerModal` gained the system row (its sub shows
  `resolveSystemLang()`, NOT the current language — they differ under an
  explicit override). The dark-mode switch in تفضيلات العرض became a nav row
  opening the new `ThemePickerModal` (system/dark/light). ProfileScreen sub
  labels refresh via a local tick on sheet close because a pick that doesn't
  change the resolution doesn't remount the tree.
- **Groups in chats** (`chatPrefs`): default true — initial state +
  hydration `parsed.groupsInChats !== false` (only an explicit off hides
  them; users who never touched the toggle flip ON with this release).

## Blue links in dark mode + link-open confirmation gate (2026-12-19)

Owner requests, both shipped together:

- **Links are BLUE in dark mode, everywhere.** `ChatDark.link` is now
  `#53BDEB` (real-WhatsApp dark blue — also the read-tick blue, so
  ChatListItem ticks are now identical in both modes). It was `#7DD8BF`
  mint. `ChatDark.link` rides for actual links/mentions/invite URLs only —
  NON-link usages that borrowed the mint were pinned to explicit `#00A884`:
  the «البياع» label in ThreeDotMenu and the swipe-reply arrows in
  SwipeableMessageRow. Light mode untouched (`#027EB5`).
- **User-content links never open directly.** Taps call
  `requestOpenUrl(url)` (`services/linkConfirm.ts`) which raises the
  bottom-sheet gate mounted once in `_layout.tsx`'s RootShell
  (`LinkConfirmHost`). The sheet spells out the destination host
  (`linkHost()` — regex-based, NOT `new URL()` which is partial on RN) over
  the full href so disguised links can't hide behind anchor text; only
  «فتح الرابط» performs `Linking.openURL`. Wired call sites: MessageText
  URLs, LinkPreviewCard, group-invite bubbles, ContactInfoModal link rows.
  DELIBERATELY still direct (app chrome, not user content): media/document
  opens on our CDN, avatar downloads, SupportModal contacts, OriginsScreen
  Google-Maps, PlansScreen sales, the self-update APK. When adding a new
  link tap, decide consciously: user content → requestOpenUrl, chrome →
  direct.

## Sticker system — phone bootstrap pull (2026-12-19)

Three ingest lanes fill `crm_stickers` (dedupe by content sha256, ordering
strictly `last_used_at` desc — owner rule: MRU first, favorites do NOT pin):

1. **Pass-through capture** — any sticker in any chat (in/out) auto-captured
   in `WhatsAppWebhookController` + outgoing sends.
2. **Pairing bootstrap** — history-sync `recentStickers` (proto field 11),
   ingested as favorites on the first chunk (`stickers` key in the
   whatsapp/history-sync webhook body — the dispatcher builds webhook bodies
   FIELD BY FIELD, so any new history-sync field must be added there too).
3. **On-demand pull (SEND_RECENT_STICKER_BOOTSTRAP, pdo type 1)** — engine
   `requestStickerBootstrap()` → `POST /internal/stickers/sync` → phone
   answers async with `peerDataOperationResult[].stickerMessage` (field 2);
   WaClient downloads each webp (sticker keys == image keys) → emits
   `stickers.sync` → `whatsapp/stickers-sync` webhook → ingested as
   favorites. CRM triggers it automatically (throttled 30min/owner via
   `sticker_bootstrap_pull_{id}` cache key) inside `GET /crm/stickers` —
   response carries `syncing: true` when a pull is in flight — and manually
   via `POST /crm/stickers/sync`. Mobile StickerPanel re-polls 3×8s when
   `syncing` so fresh stickers materialize in place.
   **The phone only answers when WhatsApp is awake on it** — pulls fired
   overnight queue server-side as e2e messages and complete whenever the
   phone reconnects. Verified end-to-end 2026-12-19 via simulated webhook
   (`imported:1`, malformed rows skipped); the phone-answer link itself was
   untestable at 3am (phone asleep).

Engine internal vhost ports are SWAPPED vs intuition: **8088 = CRM backend,
8089 = main Wavixa backend** (`wavixa-crm-internal` vs `wavixa-internal`
nginx configs). Test webhooks against 8088 or you get the main app's 500.

## Stale-APK publish race — notification outran the build (2026-12-19, owner-reported)

**The worst kind of release bug: silent.** Owner reported the update push
arrived BEFORE the APK finished uploading — investigation found worse: the
published v50 APK embedded a bundle with NONE of the release's features.
Root cause chain:

- `org.gradle.parallel=true` + incremental `assembleRelease` — the package
  tasks consumed LEFTOVER outputs from the previous build while the fresh JS
  bundle was still being written. The stale outputs APPEAR in
  `build/outputs/apk/release/` minutes before the real build finishes, and
  the script copied/published them as-is.
- Proof pattern: bundle embedded in published APK hashes differently from
  the build-tree bundle AND lacks the release's feature strings; APK output
  mtimes predate the bundle's own write completion.

**Hardening now in `release-apk.sh` + `CrmApkPublish`:**

1. Pre-build cleanup — `rm -rf app/build/outputs/apk +
   app/build/generated/assets/react/release` so no stale artifacts exist for
   packaging to consume; a race becomes a loud build FAILURE, never a bad
   publish.
2. Freshness gate post-build — refuse to publish unless: bundle file mtime
   AND APK mtime are newer than script start AND the APK-embedded bundle's
   sha256 EQUALS the build-tree bundle's sha256. Any mismatch aborts before
   staging.
3. Atomic staging everywhere — copy to `*.tmp` then `rename()` for the
   versioned APK, ABI splits, and inside CrmApkPublish for
   wavixa-latest/carebot-latest pointers. nginx can never serve a
   half-written binary again (copy() overwrites in place — a 150MB copy
   leaves seconds of truncated-file exposure).
4. A botched publish is superseded by bumping to the NEXT versionCode —
   never republish same vc even with --force: devices that installed the bad
   build consider same-vc "current" and would never take the fix.

## Media outbox — durable queue for ALL sends (2026-12-19)

Owner report: media sent on flaky network VANISHED when leaving the chat —
never retried, never visible. Root cause: the text outbox deliberately never
queued media ("cache-dir files can vanish"). Full media queue now shipped:

- **Eager staging + enqueue.** `executeMediaUpload` FIRST copies the file
  into `documentDirectory/outbox_media/<clientRef>.<ext>` (picker/compressor
  cache files get reaped by the OS within hours — this is the copy that
  makes queueing possible at all) and writes the outbox row BEFORE the
  first byte uploads. App-kill mid-upload → row survives → flush replays.
  Backend `cref_*` idempotency on `client_ref` makes any replay impossible
  to duplicate — worst case it adopts the already-sent row.
- **In-flight guard (the duplicate window only the client can close).**
  PHP only sees a multipart request AFTER its body fully arrives, so two
  concurrent in-transit uploads of a big file are INVISIBLE to server-side
  dedupe — the 60s flush tick racing a slow original upload was a real
  double-send hazard. `outboxService.markInFlight/unmarkInFlight` wraps
  every upload (original AND replay); flush skips in-flight rows.
- **Outcome matrix in executeMediaUpload:** success/DUPLICATE_IN_FLIGHT/
  definitive-failure → `outboxService.remove` (which also deletes the
  staged file); no-response → bubble flips `queued` (clock icon —
  MessageBubble renders it generically) and the row rides the flush;
  ambiguous timeout → row KEPT (replay either dedupe-adopts or resends).
- **Bubble re-inflation.** `injectOutboxBubbles` rebuilds media rows with
  the staged file as `local_uri` (thumbnails/players render instantly) and
  reconciles cache-restored bubbles stuck on pending/failed/ambiguous back
  to `queued` whenever a live outbox row exists for their client_ref.
- **Orphan reaper** runs at outbox init — staged files whose row vanished
  (dismissed bubbles, mid-write crashes) or older than 7 days get deleted.
- **Flush triggers unchanged:** realtime reconnect (= network returned),
  app foreground, app start (index.tsx init+flush), 60s tick. Boundary to
  communicate honestly: a KILLED app cannot send — Android suspends all JS;
  the queue fires the moment the app is next opened. True send-while-killed
  needs a native WorkManager/foreground-service pipeline — future work.
- `absoluteFillObject` second usage in StatusViewer pendingOverlay also
  fixed (same pre-existing RN-types removal).

## Upload pipeline — compression, transport 400s, segmented statuses (2026-12-20)

Owner report: a video status stayed «جاري الرفع» for ~2 hours, leaving a chat
mid-upload effectively cancelled media sends, and a long story appeared as two
uploading items. Root causes were stacked, not one bug:

- **nginx transport artifacts are not server verdicts.** A dead keep-alive
  upload can make nginx return a bare 400 with an empty body (or 408 mid-
  body). Laravel validation failures are JSON 422/JSON 400. Classify through
  `mobile/src/services/uploadErrors.ts`: bare 400/no-response/timeout must
  keep outbox rows retrying; only a real application verdict may remove them.
  Both status and chat multipart posts send `Connection: close` so a retry
  never reuses the poisoned socket.
- **Durability order matters.** Media rows are enqueued BEFORE preparation,
  then the RAW picker file is copied into `documentDirectory` and the row is
  updated immediately, and only then video compression starts. Never compress
  first and stage second — Android can kill the app during a minutes-long
  transcode and the row would still point at a dead cache uri. Compressed
  outputs are staged as `<ref>_c.mp4`; `videoCompressed`/status
  `videoPrepared` prevent re-encoding on every retry. The orphan reapers know
  the `_c` suffix, and status reaping also honors URIs shared by several
  segment jobs.
- **Local video compression is native.** `react-native-compressor` 2.0.6 +
  `react-native-nitro-modules` 0.36.3 were added with the (no-op) Expo config
  plugin. `videoCompression.ts` lazy-requires the module and falls back to
  the raw file, so compression must never be a hard failure. Compression is
  serialized globally and holds the module's partial wake lock while native
  transcoding runs. Gradle configuration plus
  `:react-native-compressor:assembleRelease` and
  `:react-native-nitro-modules:assembleRelease` passed locally, but this is
  still native code: it only reaches users in the NEXT APK. Camera capture
  itself is capped at 720p/2.5Mbps (`videoQuality`/`videoBitrate`) so new
  recordings do not start as multi-hundred-MB uploads.
- **Long statuses are split, but must not upload once per segment.** Mobile
  tags a multi-segment video with `segmentGroup/Index/Count`. Segment 0
  uploads the compressed master once with `source_preserve`; followers send
  only `source_upload_token` (no file bytes) and the server copies/trims the
  preserved master per ≤30s story. `crm_status_source_uploads` (migration
  `2026_12_21_000002`) stores tokens for 12h, the final segment deletes the
  master after success, and `crm:prune-status-source-uploads` runs hourly
  for abandoned groups. A 410 `SOURCE_UPLOAD_EXPIRED` flips the follower to
  `sourceReupload` and re-uploads the local master once. The status pump
  must keep the leader-dependency gate: followers cannot run while segment
  zero still exists.
- **Duration injection is mandatory for splitting.** `hasVideoChanges` only
  honors `trimEnd` when `duration` exists. An unedited long video arrives
  with `editSpec=null`, so `StatusesScreen.sendEdited` injects the source
  duration into every segment spec — without it segment 0 posted the full
  video while later segments were trimmed.
- UI now labels split uploads «جزء 1 من 2» and shows «جاري التجهيز» during
  compression/copy so the two rows are understood as WhatsApp segments, not
  duplicate sends.
- **Segment length is 90s (2026-12-22), not 30s** — owner-requested WhatsApp
  parity: `STATUS_VIDEO_LIMIT` in `StatusesScreen.tsx` = 90, and the
  ImagePicker `videoMaxDuration: 30` cap was REMOVED so longer videos can be
  picked and split instead of rejected at the gallery. Server-side the trim
  transcode (`CrmMediaEditService::applyVideoEdits`) needed
  `Process::timeout(150)` — the old 90s wall cap killed ~90s-segment encodes
  (150 stays under nginx `fastcgi_read_timeout 180` for /api/crm/).
- **Dead-leader follower stall fixed (2026-12-22).** A permanently-failed
  segment 0 (`state:'failed'` + no `next_retry_at`) used to pin its
  followers in «جاري النشر» forever — the shared-master wait gate never
  released. The pump now fails followers whose leader died terminally, so
  the whole segmented post surfaces «تعذر الإرسال» instead of hanging.

## CRM web frontend deploy — atomic build (2026-12-19)

nginx (`/etc/nginx/sites-enabled/crm.wavixa.net`) serves the SPA straight from
`/var/www/WavixaCRM/frontend/dist` (`root` + `/crm-static/` alias — vite
`base:'/crm-static/'`). `npm run build` now builds into `dist.new` then swaps
with one `mv` — before this, vite emptied `dist` for the whole ~30s build
window and any user loading the site mid-build got a broken/blank CRM (the
"sidebar links missing" report was a user on a stale pre-deploy tab hitting
this window). Never copy this dist into `/var/www/Wavixa/backend/public`
(burned before — the `/crm-static/` base 404s everything there). Hard refresh
(Ctrl+F5) is enough after a deploy: index.html is `no-cache`, no service
worker exists.

## CRM web theme + i18n — full mobile-parity rewrite (2026-12-19)

The web CRM now mirrors the mobile app's exact look system. Read before
touching ANY CRM frontend styling or text:

- **Theme tokens.** `frontend/src/styles/crm-theme.css` defines `--wa-*`
  CSS vars: LIGHT = mobile `Colors.*` (#FFFFFF/#F8FAFB/#F0F2F5/#E9EDEF…),
  DARK = mobile `ChatDark` EXACTLY (#0B1B16/#17322A/#27453B/#35544A/#1D2F29/
  #0E5B45/#E9F1EE/#A9C3B8/#8CAAA0/#53BDEB). Never introduce raw neutral
  hexes in CRM files — use `x-[var(--wa-token)]`. Semantic colors (accent
  #00a884, danger, warning…) stay hardcoded, same rule as the app.
- **Alpha gotcha.** Tailwind 3 CANNOT apply `/NN` opacity to var() colors.
  Every token ships an rgb triplet (`--wa-xxx-rgb`); alpha usages are
  written `x-[rgb(var(--wa-token-rgb)/0.NN)]`. Do not "simplify" these back.
- **Mode resolution.** `services/themePrefs.js` — per-user localStorage
  (`crm_theme_mode_{userId}`), values light/dark/system, system resolves
  live via matchMedia, lands on `<html data-theme>`. Default is SYSTEM
  (mirrors the app) — existing users on light-OS browsers flip to light
  on their next load; the toggle lives in the sidebar footer gear popover
  («تفضيلات العرض»).
- **i18n literals.** `src/i18n/index.js` exports `tl()` — the mobile
  literal model: Arabic source string is the key, lookup table
  `src/i18n/crm-literals-en.json` (2,000+ entries seeded from
  mobile/src/services/i18n-en.ts + full CRM vocabulary). Missing keys
  fall back to Arabic, so coverage is incremental — wrap new UI strings
  with `$tl('…')` in templates / `tl()` in script, and add the English
  to the JSON. `wavixa-locale` stores ar/en/system (system resolves from
  navigator.language); the watcher flips `<html dir>` — dir="rtl" was
  REMOVED from all CRM files, never re-add it (dir="ltr" on phone numbers
  stays deliberate). `dateLocale()` mirrors mobile locale() for
  toLocaleDateString — never hardcode 'ar-EG'.
- **Auto-wrap tooling.** Arabic text nodes in CRM templates were wrapped
  mechanically (script in the thread history). When editing templates,
  keep the `$tl()` wrapping intact — accidentally reverting to bare
  Arabic literals silently drops translations.
- **Old slate classes.** The CRM pages used Tailwind `slate-*` scale in
  places — those were mass-converted to wa tokens too. The MAIN platform
  (non-CRM pages) still uses slate/dark navy on purpose — never convert
  files outside src/pages/crm, src/components/crm, CrmLayout.

## v53 (1.0.52) startup-crash incident — 2026-12-20 (RESOLVED in v54)

**Symptom**: instant close on every open, zero `app_release_pings` / zero
`MOBILE-APP-CRASH` log lines from ANY v53 device — death happens before
React first render (ping fires from UpdateGate mount) — i.e. native,
pre-JS. v53 is the first release with `@notifee/react-native` +
`expo-task-manager` native+dex actually linked (v52 had them
autolink-excluded → dead feature, see e223c41 history).

**ROOT CAUSE — proven end-to-end on the crash29 emulator (android-29
x86_64)**: `androidx.startup.InitializationProvider` →
`WorkManagerInitializer.create` → Room reflectively instantiates
`androidx.work.impl.WorkDatabase_Impl`, whose constructor R8 had stripped
→ `RuntimeException: Failed to create an instance of class
androidx.work.impl.WorkDatabase.canonicalName` inside the INIT provider,
before any app code (expo/expo#52173). androidx.work enters the graph via
`@notifee/react-native` → `androidx.work:work-runtime`; expo-task-manager
links it too. R8's full-mode stripping of reflection-only constructors is
the hazard — library consumer-proguard rules did NOT cover it. The exact
FATAL trace was reproduced on the stock v53 APK (death ~53s after launch
on the slow software emulator — always wait past that mark when testing).

**Fix**: keep rules in `android/app/proguard-rules.pro` —
`-keep class * extends androidx.room.RoomDatabase { <init>(); }` and
`-keep class * extends androidx.work.InputMerger { <init>(); }`.
**Durable form**: the same rules live in `app.json` under
`expo-build-properties` → `android.extraProguardRules` (string, appended
to proguard-rules.pro at prebuild) — the generated `android/` tree is
gitignored and wiped by prebuild, so the rules MUST live in app.json or
the next prebuild silently re-bricks the fleet. Verified: v54 x86_64
split boots clean on the same emulator (ExpoModulesCore AppContext/JSI
init lines, zero FATAL), apksigner cert SHA-256 matches v52 exactly.

**v54 (1.0.53) PUBLISHED 2026-12-20 ~03:00 CET** (row 49) — first release
carrying notifee+taskmanager native, the media-outbox hardening
(fe02966) AND react-native-compressor/nitro native. `wavixa-latest.apk`
now points at v54, so v53-bricked devices that manually reinstall land
directly on the fixed build. Emulator lesson: the android-34 image's
`pm install` dies with a StorageManagerService NPE — use the android-29
`crash29` AVD for install/launch verification; the universal APK ships
x86/x86_64 libs precisely so this is possible.

**Emergency containment that was done for v53**: pulled release row 48
from `app_releases` (backup `/tmp/app_release_48_backup.json`) and
repointed `/var/www/WavixaCRM/apk/wavixa-latest.apk` back to the v52
binary.

**Ruled out by static analysis** (all on the published universal APK):
- guava/eventbus "missing" — FALSE ALARM: classes ARE in the dex, R8-renamed
  consistently (`Lyy3` etc. present; mapping.txt shows them kept; the outer
  MoreExecutors shell got inlined-away consistently). NOT issue #1114.
- NotifeeInitProvider authority correct; R8 keep rules merged; native .so
  set IDENTICAL to v52 (34 libs); splits contain both dexes; notifee core
  provider init path (store context → Notifee.initialize → EventSubscriber
  Set.add) is trivially safe; dead wrapper methods stripped (no
  ReactNativeVersion hazard).
- The ONLY v52↔v53 dex delta is notifee+taskmanager java code.

## Call-audio js-fatal + background-call death — root causes + fixes (2026-12-21)

Three production failures behind «المكالمة بتقفل التطبيق ومش بتشتغل بره»,
all fixed in vc55 (1.0.54):

**1. js-fatal RangeError mid-call (the instant-close).** Production crash
reports (`MOBILE-APP-CRASH` ×3, two devices) showed
`new TypedArray...buffer's size must be evenly divisible` at
`Int16Array (native)` inside the WS dispatch chain. Any odd-length or torn
PCM frame hitting `new Int16Array(buffer)` throws, and because it fires in
`ws.onmessage` the exception escapes as a js-fatal that kills the app the
moment call audio starts flowing — for BOTH caller and callee. The bug was
latent since the feature was written; it only became reachable in v54, the
first build where calls work at all (v52 lacked the native modules, v53
died at boot). Fix in `callService.ts`: `pcm16From()` constructs with
explicit element count (`new Int16Array(buf, 0, byteLength>>1)`) — never
throws on any input — and the whole onmessage handler is try/catched so a
malformed frame drops instead of dying. Never construct typed arrays over
raw wire buffers anywhere in this codebase.

**2. Calls died when backgrounded — missing microphone FGS type.**
Android 9+ revokes mic capture the moment the activity leaves foreground
unless a `microphone`-type foreground service runs. react-native-audio-api
SHIPS one (`CentralizedForegroundService` + `RecordingNotificationManager`)
but the plugin's defaults declare only `mediaPlayback` — and the runtime
ANDs requested types with manifest-declared types, so the mic bit was
masked out forever. Fix: app.json plugin entry is now the array form with
`androidFSTypes: ['mediaPlayback','microphone']` and
`FOREGROUND_SERVICE_MICROPHONE` in androidPermissions — AND the generated
`android/app/src/main/AndroidManifest.xml` was patched directly (prebuild
never runs here, so app.json alone changes nothing for the build — same
lesson as the proguard rules). `callService` pins the library's recording
notification for the call duration (`pinCallNotification` in ensureMedia,
`unpinCallNotification` in teardown); its native stop action fires
`recordingNotificationStop` → treated as hangup. While pinned, the process
+ mic + WS all survive backgrounding — WhatsApp's exact model.

**3. Push tokens gated behind notification permission.**
`setupPush` only registered the FCM token when the permission was granted —
a user who denied it once stayed invisible to the backend forever, even
after enabling it later in system settings. Registration now always runs.
Separate production fact: user 158 (owner of pharmacy session 32) had ZERO
registered tokens on 2026-12-21 — ring pushes target
`[session owner, assigned agent]`, so calls to the pharmacy rang nobody.
When diagnosing "no pushes", check `users.expo_push_tokens` FIRST.

**Verification constraint**: the full ring→answer→background-audio chain
needs a real device (emulator mic is hollow and FCM delivery to Xiaomi/Honor
ROMs has OEM-specific suppression the lab can't reproduce). The owner
validates on his fleet; the emulator only boot-smokes.
