# WavixaCRM — Project Notes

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
  `android/app/build/outputs/apk/release/app-release.apk` with gradle
  (JAVA_HOME=/opt/jdk-17.0.21.1+2 — not on PATH by default), stages it as
  `apk/wavixa-v<vc>-<name>.apk`, publishes, then auto-bumps
  `android/version.properties` (VERSION_CODE +1, patch +1) which
  `app/build.gradle` reads — versions never collide and need no manual edits.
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

### Push sound gotcha (2026-11-30) — channel v3

Android notification-channel sound is **immutable once created** and must
reference a `res/raw/<name>` resource — `assets/` files are invisible to
the OS. `wavixa_messages_v2` shipped pointing at `notify_tone` while only
`notify_ding.wav`/`ringtone.wav` were in `res/raw` → silent channel locked
on every install. Now on `wavixa_messages_v3` (CHANNEL_ID in
`mobile/src/services/notifications.ts` MUST stay in sync with the two
`channel_id` literals in `backend/app/Services/ExpoPushService.php`) with
`res/raw/notify_tone.wav` present. Any future sound change needs a NEW
channel id in both places — same trap as v1→v2.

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

## Queue worker must be restarted after code changes

`wavixa-crm-queue.service` is a LONG-RUNNING `queue:work` daemon — PHP keeps
every already-loaded class in memory forever. After adding a job OR new
model columns: `systemctl restart wavixa-crm-queue`, or the stale in-memory
model silently DROPS new `$fillable` keys in `update()` calls (jobs report
DONE, rows never change — no error anywhere). Burned once (2026-11-27):
~200 business-profile jobs completed "successfully" while writing nothing.

Same rule applies to `wavixa-queue.service` on the main platform.

## Engine location

`wavixa-engine.service` runs `/var/www/Wavixa/whatsapp-engine/dist/index.js`.
After engine changes: `npm run build` there, then
`systemctl restart wavixa-engine`. CRM webhooks arrive on
`http://127.0.0.1:8088/api` (loopback, `wavixa-internal` vhost).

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
