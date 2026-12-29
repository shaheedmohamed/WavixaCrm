<?php

namespace App\Http\Controllers;

use App\Jobs\GenerateAIReplyJob;
use App\Models\WhatsAppAutoReply;
use App\Models\WhatsAppAutoReplyLog;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use App\Jobs\SendDelayedAutoReplyJob;
use App\Jobs\SendWhatsAppMessageJob;
use App\Services\AutoReplySchedule;
use App\Services\CrmConversationPrivacy;
use App\Services\UserReputationService;
use App\Services\MetaPixelService;
use App\Services\WebhookDispatcher;
use App\Services\WhatsAppEngineReconciler;
use App\Services\WhatsAppLidResolver;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class WhatsAppWebhookController extends Controller
{
    /**
     * Resolve the session the node service is talking about. The service
     * identifies sessions by session_token, falling back to user_id for
     * legacy sessions created before tokens existed.
     */
    private function resolveSession(string $nodeUserId): ?WhatsAppSession
    {
        $session = WhatsAppSession::where('session_token', $nodeUserId)->first();

        if (!$session && ctype_digit($nodeUserId)) {
            $session = WhatsAppSession::where('user_id', (int) $nodeUserId)
                ->orderByDesc('last_activity_at')
                ->first();
        }

        return $session;
    }

    /**
     * Restrict a whatsapp_messages query to rows belonging to THIS WhatsApp
     * account: every session row ever bound to the account's phone number
     * (a re-paired device gets a new sessions.id while old message rows keep
     * the stale/NULL session_id), but never a sibling ACCOUNT's copy — two
     * of the owner's devices in the same group each receive the stanza and
     * must keep their own row.
     */
    private function scopeToAccount($query, WhatsAppSession $session): void
    {
        $ids = [$session->id];
        if ($session->phone_number) {
            $ids = array_merge($ids, WhatsAppSession::where('user_id', $session->user_id)
                ->where('phone_number', $session->phone_number)
                ->pluck('id')->all());
        }
        $query->where(function ($q) use ($ids) {
            $q->whereIn('session_id', array_values(array_unique($ids)))
              ->orWhereNull('session_id');
        });
    }

    /**
     * Find-or-update an incoming row keyed by WhatsApp account, not by CRM
     * user: a user-wide (user_id, message_id) upsert let the second member
     * device's webhook steal a shared-group row into ITS conversation —
     * the sibling chat kept a last_message preview for a message it no
     * longer held (visible in the list, empty inside).
     */
    private function upsertMessageForAccount(WhatsAppSession $session, string $messageId, array $values): WhatsAppMessage
    {
        $query = WhatsAppMessage::where('user_id', $session->user_id)
            ->where('message_id', $messageId);
        $this->scopeToAccount($query, $session);
        $existing = $query->orderByRaw('session_id = ? DESC', [$session->id])->first();

        if ($existing) {
            // Never overwrite CRM ownership/idempotency metadata or downgrade status on echo upsert.
            $existingUpdates = $values;
            if ($existing->origin && $existing->origin !== WhatsAppMessage::ORIGIN_PHONE_ECHO) {
                unset($existingUpdates['origin'], $existingUpdates['sent_by_user_id'], $existingUpdates['idempotency_key']);
            }
            if (!empty($existing->idempotency_key) && empty($existingUpdates['idempotency_key'])) {
                unset($existingUpdates['idempotency_key']);
            }
            if (WhatsAppEngineReconciler::statusRank($existing->status) >= WhatsAppEngineReconciler::statusRank($existingUpdates['status'] ?? null)) {
                unset($existingUpdates['status'], $existingUpdates['delivered_at']);
            }
            if (is_array($existing->payload) && isset($existingUpdates['payload']) && is_array($existingUpdates['payload'])) {
                $existingUpdates['payload'] = array_merge($existing->payload, $existingUpdates['payload']);
            }
            $existing->update($existingUpdates);
            $row = $existing->fresh() ?? $existing;
        } else {
            $row = WhatsAppMessage::create($values + [
                'user_id' => $session->user_id,
                'session_id' => $session->id,
                'message_id' => $messageId,
            ]);
        }

        // Media rows with CDN coords but no stored file (history-sync writes
        // meta only; receive-time engine downloads can fail silently) get a
        // queued heal — delayed so an in-flight message.media patch wins and
        // the job just no-ops. Only recent rows: backfill chunks would
        // otherwise flood the queue, and the sweeper covers them.
        if (($row->timestamp ?? $row->created_at) >= now()->subDay()
            && \App\Jobs\ResolvePendingMediaJob::needsResolve($row)
        ) {
            dispatch(\App\Jobs\ResolvePendingMediaJob::forRow($row->id))
                ->delay(now()->addSeconds(3));
        }

        return $row;
    }

    /**
     * Presence-subscribe to a contact so WhatsApp pushes their typing
     * chatstate stanzas to the engine. Debounced per jid — incoming webhooks
     * fire on every message, the stanza only needs to go out occasionally.
     */
    private function subscribePresence(WhatsAppSession $session, string $jid): void
    {
        try {
            if (!$jid || str_ends_with($jid, '@broadcast') || $session->status !== 'connected') {
                return;
            }
            if (!Cache::add("crm_psub:{$session->id}:{$jid}", 1, 60)) {
                return;
            }
            $token = $session->session_token ?: (string) $session->id;
            Http::withHeaders([
                'Authorization' => 'Bearer ' . config('services.whatsapp.api_key', 'wavixa-local-api-key-2026'),
            ])
                ->timeout(5)
                ->post(rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/') . '/internal/presence/subscribe', [
                    'sessionId' => $token,
                    'jids' => [$jid],
                ]);
        } catch (\Throwable $e) {
            Log::debug('presence subscribe failed: ' . $e->getMessage());
        }
    }

    /**
     * Handle a session becoming connected in the node service.
     */
    public function connected(Request $request)
    {
        $data = $request->validate([
            'userId' => 'required|string',
            'phoneNumber' => 'nullable|string',
        ]);

        $session = $this->resolveSession($data['userId']);

        if (!$session) {
            Log::warning("WhatsApp connected webhook: no session for {$data['userId']}");
            return response()->json(['success' => false, 'message' => 'Session not found'], 404);
        }

        $session->update([
            'status' => 'connected',
            'phone_number' => $data['phoneNumber'] ?? $session->phone_number,
            'connected_at' => now(),
            'last_activity_at' => now(),
        ]);

        try {
            MetaPixelService::track(
                'ConnectWhatsApp',
                $session->user,
                [
                    'content_name' => 'WhatsApp Device Connected',
                    'content_type' => 'device',
                    'phone_number' => $session->phone_number,
                ],
                "whatsapp-connected-{$session->id}-" . time(),
                'https://wavixa.net/devices'
            );
        } catch (\Throwable $e) {
            Log::error('MetaPixel ConnectWhatsApp webhook error: ' . $e->getMessage());
        }

        Log::info("WhatsApp session {$session->id} marked connected ({$session->phone_number})");

        // Provision a dedicated call-bridge instance for this number — the
        // watcher starts wavixa-callbridge@<phone> within ~10s and it emits
        // its own WA Web pairing QR (fetched via /crm/call/qr?phone=).
        if ($session->phone_number) {
            try { \App\Services\CallBridgeManager::ensure($session->phone_number); }
            catch (\Throwable $e) { Log::debug('call-bridge provision failed: ' . $e->getMessage()); }
        }

        try {
            event(new \App\Events\CrmRealtimeEvent($session->user_id, 'device.status', [
                'session_id' => $session->id,
                'phone_number' => $session->phone_number,
                'status' => 'connected',
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (device.status) failed: ' . $e->getMessage());
        }

        return response()->json(['success' => true]);
    }

    /**
     * Handle a session dropping in the node service. Without this the DB keeps
     * a stale "connected" row and system messages (OTP) are routed to a dead device.
     */
    public function disconnected(Request $request)
    {
        $data = $request->validate([
            'userId' => 'required|string',
            'reason' => 'nullable|string',
        ]);

        $session = $this->resolveSession($data['userId']);

        if (!$session) {
            Log::warning("WhatsApp disconnected webhook: no session for {$data['userId']}");
            return response()->json(['success' => false, 'message' => 'Session not found'], 404);
        }

        $session->update([
            'status' => 'disconnected',
            'last_activity_at' => now(),
        ]);

        if ($session->user) {
            UserReputationService::recalculateIfStale($session->user, 0);
        }

        $reason = $data['reason'] ?? 'unknown';
        Log::warning("WhatsApp session {$session->id} marked disconnected (reason: {$reason})");

        try {
            event(new \App\Events\CrmRealtimeEvent($session->user_id, 'device.status', [
                'session_id' => $session->id,
                'phone_number' => $session->phone_number,
                'status' => 'disconnected',
                'reason' => $reason,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (device.status) failed: ' . $e->getMessage());
        }

        try {
            app(\App\Services\AdminAlertService::class)
                ->notifySessionDisconnected($session->id, $session->phone_number, $reason);
        } catch (\Throwable $e) {
            Log::error('AdminAlert: failed to send disconnect alert: ' . $e->getMessage());
        }

        // Notify the device owner directly if their device disconnected.
        $user = $session->user;
        if ($user && $user->phone_number && $user->phone_number !== $session->phone_number) {
            try {
                \App\Services\SystemWhatsAppService::sendMessage(
                    $user->phone_number,
                    "🔌 تنبيه انقطاع الاتصال\n\nجهازك {$session->phone_number} انقطع عن WhatsApp.\n\nلإعادة الربط، افتح لوحة التحكم وامسح رمز الـ QR مرة أخرى.\n\nشكراً لاستخدامك Wavixa."
                );
            } catch (\Throwable $e) {
                Log::error('UserAlert: failed to send disconnect notification: ' . $e->getMessage());
            }
        }

        return response()->json(['success' => true]);
    }

    /**
     * Handle message sent webhook from WhatsApp service.
     */
    public function messageSent(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required',
                'to' => 'required|string',
                'message' => 'nullable|string',
                'messageType' => 'nullable|string',
                'messageId' => 'required|string',
                'clientMessageId' => 'nullable|string|max:120',
                'mediaUrl' => 'nullable|string',
                'autoReply' => 'nullable',
                'timestamp' => 'nullable',
            ]);

            $session = $this->resolveSession((string) $data['userId']);

            if (!$session) {
                Log::warning("WhatsApp message sent: no session for {$data['userId']}");
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            $userId = $session->user_id;
            $from = $session->phone_number;
            $sessionId = $session->id;

            // Link the send to its CRM conversation — sends originating
            // outside the CRM (API, campaigns) otherwise orphan the row.
            // For 1:1 chats, create the conversation if this is a new contact.
            $toDigits = preg_replace('/\D/', '', $data['to']);
            $toJid = str_contains((string) $data['to'], '@')
                ? $data['to']
                : $toDigits . '@s.whatsapp.net';
            $isGroupDest = str_ends_with((string) $toJid, '@g.us');
            $conversation = WhatsAppConversation::where('session_id', $sessionId)
                ->where(function ($q) use ($data, $toDigits, $toJid) {
                    $q->where('contact_jid', $data['to'])
                      ->orWhere('contact_jid', $toJid)
                      ->orWhere('contact_phone', $toDigits);
                })
                ->first();

            $conversation = $this->adoptOrphanedConversation(
                $session, $toJid, $isGroupDest ? null : ($toDigits ?: null), $conversation
            );

            if (!$conversation && $toDigits && !$isGroupDest) {
                try {
                    $conversation = WhatsAppConversation::create([
                        'session_id' => $sessionId,
                        'user_id' => $userId,
                        'contact_jid' => $toJid,
                        'contact_phone' => $toDigits,
                        'contact_name' => DB::table('whatsapp_pushnames')->where('jid', $toJid)->value('pushname')
                            ?: '+' . $toDigits,
                        'last_message' => $data['message'] ?? '',
                        'last_message_type' => $data['messageType'] ?? 'text',
                        'last_message_direction' => 'outgoing',
                        'last_message_status' => WhatsAppMessage::STATUS_SENT,
                        'last_message_at' => now(),
                    ]);
                } catch (\Illuminate\Database\QueryException $e) {
                    // Lost the insert race to a parallel webhook — adopt the
                    // row it created.
                    $conversation = WhatsAppConversation::where('session_id', $sessionId)
                        ->where(function ($q) use ($data, $toDigits, $toJid) {
                            $q->where('contact_jid', $data['to'])
                              ->orWhere('contact_jid', $toJid)
                              ->orWhere('contact_phone', $toDigits);
                        })
                        ->first();
                    if (!$conversation) {
                        throw $e;
                    }
                }
            }

            // Find-or-create must be serialized per message_id: the engine fires
            // this webhook at the same moment it answers the caller's send
            // request, so CRM/job writers insert concurrently. Without a lock
            // both sides miss the lookup and the message is stored twice.
            $lockName = 'wa_msg_sent_' . sha1($sessionId . '|' . $data['messageId']);
            $locked = (int) (DB::select('SELECT GET_LOCK(?, 10) AS l', [$lockName])[0]->l ?? 0);

            $priorStatus = null;
            try {
                // Find the message by messageId or idempotency_key first, then fall back
                // to conversation-scoped pending adoption.
                $message = WhatsAppMessage::where('message_id', $data['messageId']);
                $this->scopeToAccount($message, $session);
                $message = $message->first();

                if (!$message && !empty($data['clientMessageId'])) {
                    $message = WhatsAppMessage::where('session_id', $sessionId)
                        ->where('idempotency_key', $data['clientMessageId'])
                        ->first();
                }

                if (!$message) {
                    $tail = mb_substr(trim((string) ($data['message'] ?? '')), -20);
                    $candidates = WhatsAppMessage::where('session_id', $sessionId)
                        ->where('direction', 'outgoing')
                        ->where(function ($q) {
                            $q->whereNull('origin')->orWhere('origin', '!=', WhatsAppMessage::ORIGIN_PHONE_ECHO);
                        })
                        ->where(function ($q) use ($data) {
                            $q->whereNull('message_id')->orWhere('message_id', '')
                              ->orWhere('message_id', 'like', 'pend_media_%')
                              ->orWhere('message_id', $data['messageId']);
                        })
                        ->when($conversation, fn ($q) => $q->where('conversation_id', $conversation->id))
                        ->where(function ($q) {
                            $q->where('created_at', '>=', now()->subMinutes(10))
                              ->orWhereIn('status', [
                                  WhatsAppMessage::STATUS_PENDING,
                                  WhatsAppMessage::STATUS_QUEUED,
                                  WhatsAppMessage::STATUS_PROCESSING,
                                  WhatsAppMessage::STATUS_RETRYING,
                                  WhatsAppMessage::STATUS_AMBIGUOUS,
                              ]);
                        })
                        ->orderByDesc('id')
                        ->limit(3)
                        ->get();
                    $message = $candidates->first(function ($m) use ($data, $tail) {
                        if ($m->message === ($data['message'] ?? '')) {
                            return true;
                        }
                        if ($tail !== '' && str_contains((string) $m->message, $tail)) {
                            return true;
                        }
                        $t = $data['messageType'] ?? 'text';
                        return $t !== 'text' && $m->message_type === $t && str_starts_with((string) $m->message_id, 'pend_media_');
                    });
                    if (!$message && $candidates->count() === 1) {
                        $message = $candidates->first();
                    }
                }

                if ($message) {
                    $priorStatus = $message->status;
                    $updateData = [
                        'completed_at' => $message->completed_at ?: now(),
                        'sent_at' => $message->sent_at ?: now(),
                        'error_message' => null,
                    ];
                    // Forward-only: never rewind delivered/read back to sent.
                    if (WhatsAppEngineReconciler::statusRank($message->status) < WhatsAppEngineReconciler::statusRank(WhatsAppMessage::STATUS_SENT)) {
                        $updateData['status'] = WhatsAppMessage::STATUS_SENT;
                    }
                    if (empty($message->message_id) || str_starts_with((string) $message->message_id, 'pend_media_')) {
                        $updateData['message_id'] = $data['messageId'];
                    }
                    if (empty($message->idempotency_key) && !empty($data['clientMessageId'])) {
                        $updateData['idempotency_key'] = $data['clientMessageId'];
                    }
                    if (empty($message->from) && $from) {
                        $updateData['from'] = $from;
                    }
                    if (empty($message->session_id) && $sessionId) {
                        $updateData['session_id'] = $sessionId;
                    }
                    if (empty($message->message) && !empty($data['message'])) {
                        $updateData['message'] = $data['message'];
                    }
                    if (empty($message->message_type)) {
                        $updateData['message_type'] = $data['messageType'] ?? 'text';
                    }
                    if (empty($message->media_url) && !empty($data['mediaUrl'])) {
                        $updateData['media_url'] = $data['mediaUrl'];
                    }
                    if (empty($message->conversation_id) && $conversation) {
                        $updateData['conversation_id'] = $conversation->id;
                    }
                    $message->update($updateData);
                } else {
                    // Create a new message record if it doesn't exist
                    $message = WhatsAppMessage::create([
                        'user_id' => $userId,
                        'session_id' => $sessionId,
                        'conversation_id' => $conversation?->id,
                        'from' => $from,
                        'to' => $toJid,
                        'message' => $data['message'] ?? '',
                        'message_type' => $data['messageType'] ?? 'text',
                        'message_id' => $data['messageId'],
                        'idempotency_key' => $data['clientMessageId'] ?? null,
                        'media_url' => $data['mediaUrl'] ?? null,
                        'status' => WhatsAppMessage::STATUS_SENT,
                        'direction' => 'outgoing',
                        'origin' => !empty($data['autoReply']) ? WhatsAppMessage::ORIGIN_CRM_BOT : WhatsAppMessage::ORIGIN_CRM_API,
                        'sent_at' => now(),
                        'timestamp' => now(),
                    ]);
                }
            } finally {
                if ($locked) {
                    DB::select('SELECT RELEASE_LOCK(?)', [$lockName]);
                }
            }

            if ($conversation && (
                CrmConversationPrivacy::isClearedInactive($conversation)
                || CrmConversationPrivacy::messageHiddenByClear(
                    $conversation,
                    $message->timestamp,
                    $message->created_at
                )
            )) {
                if (!$message->crm_hidden_at) {
                    $message->update(['crm_hidden_at' => $conversation->cleared_at ?: now()]);
                }
                return response()->json(['success' => true, 'message' => 'Message recorded in retained history']);
            }

            if ($priorStatus !== null && in_array($priorStatus, [
                WhatsAppMessage::STATUS_PENDING,
                WhatsAppMessage::STATUS_QUEUED,
                WhatsAppMessage::STATUS_PROCESSING,
                WhatsAppMessage::STATUS_RETRYING,
                WhatsAppMessage::STATUS_AMBIGUOUS,
            ], true) && $message->status === WhatsAppMessage::STATUS_SENT) {
                $this->broadcastStatus($message);
            }

            // Update auto reply log status if this was an auto reply
            WhatsAppAutoReplyLog::where('outgoing_message_id', $message->id)->update([
                'status' => 'sent',
                'status_reason' => 'تم إرسال الرد التلقائي للعميل بنجاح',
            ]);

            // Human takeover — ONLY an explicit stop command pauses the bot
            // («يوقف / stop / سيبه / 🛑»); ordinary human sends leave it
            // running side-by-side. «اشتغل / resume» clears a live pause.
            if ($conversation && empty($data['autoReply']) && !($message?->payload['bot'] ?? false)) {
                $sentBody = (string) ($data['message'] ?? '');
                if (\App\Services\SellerBot\SellerBotService::isBotResumeText($sentBody)) {
                    $conversation->update(['ai_disabled_until' => null]);
                    $this->setSellerBotPausedBy($session, $conversation, null);
                } elseif (\App\Services\SellerBot\SellerBotService::isBotStopText($sentBody)) {
                    $this->pauseSellerBotForHumanReply($session, $conversation);
                }
            }

            Log::info("WhatsApp message sent: {$data['messageId']}");

            return response()->json([
                'success' => true,
                'message' => 'Message status updated',
            ]);
        } catch (\Exception $e) {
            Log::error("Error processing message sent webhook: " . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Error processing webhook',
                'error' => $e->getMessage(),
            ], 500);
        }
    }

    /**
     * Handle message delivered webhook from WhatsApp service.
     */
    public function messageDelivered(Request $request)
    {
        return $this->updateReceiptStatus($request, WhatsAppMessage::STATUS_DELIVERED);
    }

    /**
     * Handle message read webhook from WhatsApp service.
     */
    public function messageRead(Request $request)
    {
        return $this->updateReceiptStatus($request, WhatsAppMessage::STATUS_READ);
    }

    /**
     * Delivery/read receipts arrive batched from the engine (a reconnect can
     * dump hundreds at once). One query per batch, no status downgrades, and
     * a single broadcast per owner.
     */
    private function updateReceiptStatus(Request $request, string $status)
    {
        try {
            $data = $request->validate([
                'userId' => 'nullable',
                'messageId' => 'required_without:messageIds|nullable|string',
                'messageIds' => 'required_without:messageId|nullable|array|max:200',
                'messageIds.*' => 'string',
                'timestamp' => 'required',
            ]);

            $ids = $data['messageIds'] ?? [$data['messageId']];

            // Status view receipts: from=status@broadcast with participant=
            // the VIEWER's device jid — these ack our own story posts and
            // fill the "شوهدت من" sheet, not the messages table.
            if (str_ends_with((string) $request->input('from', ''), '@broadcast')) {
                return $this->recordStatusViewers($request, $status, $ids);
            }

            $rank = WhatsAppEngineReconciler::STATUS_RANK;
            $tsColumn = $status === WhatsAppMessage::STATUS_READ ? 'read_at' : 'delivered_at';
            $eventName = $status === WhatsAppMessage::STATUS_READ ? 'message.read' : 'message.delivered';

            // Receipts are per-device: a shared-group stanza exists once per
            // member session, and this session's receipt must only advance
            // its own copy. Fall back to the global match when the resolved
            // session turns out to be a sibling device (numeric-id fallback).
            $session = !empty($data['userId']) ? $this->resolveSession((string) $data['userId']) : null;
            $query = WhatsAppMessage::whereIn('message_id', $ids);
            if ($session) {
                $this->scopeToAccount($query, $session);
            }
            $messages = $query->get();
            if ($messages->isEmpty() && $session) {
                $messages = WhatsAppMessage::whereIn('message_id', $ids)->get();
            }

            $convLastStatus = [];
            $extraByUser = []; // cumulative bumps, keyed by owner for broadcast
            foreach ($messages as $message) {
                if (($rank[$message->status] ?? 0) >= ($rank[$status] ?? 0)) {
                    continue; // never downgrade (read → delivered on out-of-order receipts)
                }
                $message->update(['status' => $status, $tsColumn => now()]);
                // sent → read jumps over delivered — backfill the stamp.
                if ($status === WhatsAppMessage::STATUS_READ && !$message->delivered_at) {
                    $message->update(['delivered_at' => now()]);
                }

                // Keep the conversation list tick in sync: only stamp the new
                // status when this receipt is for the conversation's latest
                // message (older receipts must not rewind the list).
                if ($message->conversation_id) {
                    $bumped = WhatsAppConversation::where('id', $message->conversation_id)
                        ->where('last_message_at', '<=', $message->timestamp ?? $message->created_at)
                        ->update(['last_message_status' => $status]);
                    $convLastStatus[$message->id] = $bumped ? $status : null;

                    // WhatsApp receipts are cumulative: a delivered/read
                    // receipt for message N covers every earlier outgoing
                    // message in the same 1:1 chat (that's how one receipt
                    // blues a whole thread). Groups/broadcasts stay per-id —
                    // one participant's ack says nothing about the rest.
                    $conv = $message->conversation;
                    $jid = $conv?->contact_jid ?? '';
                    $isGroupChat = str_ends_with($jid, '@g.us')
                        || str_ends_with($jid, '@broadcast')
                        || str_ends_with($jid, '@newsletter');
                    if ($conv && !$isGroupChat) {
                        $lowerStatuses = $status === WhatsAppMessage::STATUS_READ
                            ? [WhatsAppMessage::STATUS_SENT, WhatsAppMessage::STATUS_DELIVERED]
                            : [WhatsAppMessage::STATUS_SENT];
                        $isPhoneEchoReceipt = $message->origin === WhatsAppMessage::ORIGIN_PHONE_ECHO
                            || ($message->message_id && !str_starts_with((string) $message->message_id, '3EB0'));

                        $extrasQuery = WhatsAppMessage::where('conversation_id', $conv->id)
                            ->where('direction', 'outgoing')
                            ->where('id', '!=', $message->id)
                            ->whereIn('status', $lowerStatuses)
                            ->where(function ($q) use ($message) {
                                $q->where('timestamp', '<=', $message->timestamp ?? $message->created_at)
                                    ->orWhereNull('timestamp');
                            });

                        // Never let a phone/WA-Web echo (e.g. A5... from :87)
                        // falsely paint an older stuck CRM message (3EB0...)
                        // as delivered/read — agents often re-type on :87
                        // precisely because the CRM stanza never arrived.
                        if ($isPhoneEchoReceipt) {
                            $extrasQuery->where(function ($q) {
                                $q->where('origin', WhatsAppMessage::ORIGIN_PHONE_ECHO)
                                    ->orWhere(function ($q2) {
                                        $q2->whereNull('origin')
                                            ->where('message_id', 'not like', '3EB0%');
                                    });
                            });
                        }

                        $extras = $extrasQuery->get()->filter(function ($m) {
                            $pl = is_array($m->payload) ? $m->payload : [];
                            return empty($pl['peer_reset_at']);
                        })->values();
                        if ($extras->isNotEmpty()) {
                            $extraIds = $extras->pluck('id');
                            if ($status === WhatsAppMessage::STATUS_READ) {
                                // sent → read jumps straight over delivered —
                                // fill the intermediate stamp where missing.
                                WhatsAppMessage::whereIn('id', $extraIds)
                                    ->whereNull('delivered_at')
                                    ->update(['delivered_at' => now()]);
                            }
                            WhatsAppMessage::whereIn('id', $extraIds)
                                ->update(['status' => $status, $tsColumn => now()]);
                            $extras->each(function ($m) use ($status) {
                                $m->status = $status;
                            });
                            $extraByUser[$message->user_id] =
                                ($extraByUser[$message->user_id] ?? collect())->merge($extras);
                        }
                    }
                }

                WebhookDispatcher::dispatch($message->user_id, $eventName, [
                    'message_id' => $message->id,
                    'external_message_id' => $message->message_id,
                    'to' => $message->to,
                    'from' => $message->from,
                    'message_type' => $message->message_type,
                    'status' => $message->status,
                    $tsColumn => $message->{$tsColumn},
                ]);
            }

            if ($messages->isNotEmpty() || $extraByUser) {
                $byUser = $messages->groupBy('user_id');
                foreach ($extraByUser as $uid => $extras) {
                    $byUser[$uid] = ($byUser[$uid] ?? collect())->merge($extras);
                }
                $byUser->each(function ($msgs, $userId) use ($status, $convLastStatus) {
                    try {
                        event(new \App\Events\CrmRealtimeEvent($userId, 'message.status', [
                            'status' => $status,
                            'items' => $msgs->unique('id')->map(fn ($m) => [
                                'message_id' => $m->id,
                                'external_message_id' => $m->message_id,
                                'conversation_id' => $m->conversation_id,
                                'status' => $m->status,
                                'conversation_last_status' => $convLastStatus[$m->id] ?? null,
                            ])->values()->all(),
                        ]));
                    } catch (\Throwable $e) {
                        Log::debug('CRM broadcast (message.status) failed: ' . $e->getMessage());
                    }
                });
            }

            return response()->json([
                'success' => true,
                'message' => 'Message status updated',
            ]);
        } catch (\Exception $e) {
            Log::error("Error processing {$status} webhook: " . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Error processing webhook',
                'error' => $e->getMessage(),
            ], 500);
        }
    }

    /**
     * Receipts addressed to status@broadcast — each id is a status message_id
     * and `participant` is the VIEWER's device jid. Delivered receipts mean
     * the story reached their device; only 'read' makes them a viewer (what
     * WhatsApp lists under "شوهدت من").
     */
    private function recordStatusViewers(Request $request, string $status, array $ids)
    {
        try {
            $session = !empty($request->input('userId'))
                ? $this->resolveSession((string) $request->input('userId')) : null;
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }
            if ($status !== WhatsAppMessage::STATUS_READ) {
                return response()->json(['success' => true, 'ignored' => 'delivered']);
            }

            // participant = viewing device jid — strip :device, resolve LID.
            // LID-era stanzas may carry the identity split as
            // participant_lid (+participant_pn); prefer the PN form directly.
            $participant = (string) $request->input('participant', '');
            $participantPn = (string) $request->input('participantPn', '');
            $participantLid = (string) $request->input('participantLid', '');
            $viewerPhone = '';
            if ($participantPn !== '') {
                $viewerPhone = preg_replace('/\D/', '', explode('@', $participantPn)[0]);
                if ($participantLid !== '' && $viewerPhone !== '') {
                    DB::table('whatsapp_lid_mappings')->upsert(
                        ['lid' => preg_replace('/:\d+@/', '@', $participantLid),
                         'pn' => $viewerPhone . '@s.whatsapp.net',
                         'updated_at' => now(), 'created_at' => now()],
                        ['lid'],
                        ['pn', 'updated_at']
                    );
                }
            }
            if ($viewerPhone === '' && $participantLid !== '') {
                $bare = preg_replace('/:\d+@/', '@', $participantLid);
                $pn = DB::table('whatsapp_lid_mappings')->where('lid', $bare)->value('pn');
                $viewerPhone = preg_replace('/\D/', '', explode('@', (string) $pn)[0]);
            }
            if ($viewerPhone === '' && $participant !== '') {
                $bare = preg_replace('/:\d+@/', '@', $participant);
                if (str_ends_with($bare, '@lid')) {
                    $pn = DB::table('whatsapp_lid_mappings')->where('lid', $bare)->value('pn');
                    $viewerPhone = preg_replace('/\D/', '', explode('@', (string) $pn)[0]);
                }
                if ($viewerPhone === '') {
                    $viewerPhone = preg_replace('/\D/', '', explode('@', $bare)[0]);
                }
            }
            if ($viewerPhone === '') {
                return response()->json(['success' => true, 'ignored' => 'no participant']);
            }

            $statuses = \App\Models\WhatsAppStatus::where('user_id', $session->user_id)
                ->where('is_mine', true)
                ->whereIn('message_id', $ids)
                ->get(['id', 'user_id', 'message_id', 'poster_phone']);
            if (!$statuses->count()) {
                Log::debug('status view receipt matched no own status', [
                    'ids' => $ids,
                    'viewer' => $viewerPhone,
                    'session' => $session->id,
                ]);
            }
            foreach ($statuses as $st) {
                \App\Models\WhatsAppStatusViewer::updateOrCreate(
                    ['status_id' => $st->id, 'viewer_phone' => $viewerPhone],
                    ['viewed_at' => now()]
                );
                try {
                    event(new \App\Events\CrmRealtimeEvent($st->user_id, 'status.viewer', [
                        'status_id' => $st->id,
                        'viewer_phone' => $viewerPhone,
                        'viewed_at' => now()->toIso8601String(),
                        'conversation_id' => \App\Models\WhatsAppConversation::where('user_id', $st->user_id)
                            ->where('contact_phone', $viewerPhone)->value('id'),
                        // Repeat views re-fire this event — ship the exact
                        // count so the eye badge never double-counts.
                        'viewers_count' => \App\Models\WhatsAppStatusViewer::where('status_id', $st->id)->count(),
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('CRM broadcast (status.viewer) failed: ' . $e->getMessage());
                }
            }
            return response()->json(['success' => true, 'matched' => $statuses->count()]);
        } catch (\Throwable $e) {
            Log::error('recordStatusViewers failed: ' . $e->getMessage());
            return response()->json(['success' => false, 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * Own-phone status views: the primary device syncs "I watched these"
     * via read-self/played-self receipts on status@broadcast. Mark the rows
     * viewed_at so the mobile viewer opens each ring at its first UNSEEN
     * story — WhatsApp parity for statuses watched outside the CRM app.
     */
    public function statusSelfRead(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required',
                'messageIds' => 'required|array|min:1|max:200',
                'messageIds.*' => 'string',
                'participant' => 'nullable|string',
                'participantPn' => 'nullable|string',
                'participantLid' => 'nullable|string',
                'timestamp' => 'required',
            ]);

            $session = $this->resolveSession((string) $data['userId']);
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            $rows = \App\Models\WhatsAppStatus::where('session_id', $session->id)
                ->where('is_mine', false)
                ->whereIn('message_id', $data['messageIds'])
                ->whereNull('viewed_at')
                ->get(['id', 'user_id', 'message_id']);
            if (!$rows->count()) {
                return response()->json(['success' => true, 'matched' => 0]);
            }

            $stamp = now();
            \App\Models\WhatsAppStatus::whereIn('id', $rows->pluck('id'))
                ->update(['viewed_at' => $stamp]);

            try {
                event(new \App\Events\CrmRealtimeEvent($session->user_id, 'status.self_read', [
                    'status_ids' => $rows->pluck('id')->values(),
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (status.self_read) failed: ' . $e->getMessage());
            }

            return response()->json(['success' => true, 'matched' => $rows->count()]);
        } catch (\Throwable $e) {
            Log::error('statusSelfRead failed: ' . $e->getMessage());
            return response()->json(['success' => false, 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * WhatsApp treats status@broadcast as ONE chat — a markChatAsRead with
     * messageRange.lastMessageTimestamp means every status posted up to that
     * moment was watched on the phone. Stamp viewed_at so the CRM viewer
     * skips them like WhatsApp does.
     */
    private function markBroadcastStatusesRead(?WhatsAppSession $session, int $readTs): int
    {
        if (!$session) {
            return 0;
        }
        $query = \App\Models\WhatsAppStatus::where('session_id', $session->id)
            ->where('is_mine', false)
            ->whereNull('viewed_at')
            ->whereNull('deleted_at');
        if ($readTs > 0) {
            $query->where('posted_at', '<=', \Carbon\Carbon::createFromTimestamp($readTs));
        }
        $ids = $query->pluck('id');
        if (!$ids->count()) {
            return 0;
        }
        \App\Models\WhatsAppStatus::whereIn('id', $ids)->update(['viewed_at' => now()]);
        try {
            event(new \App\Events\CrmRealtimeEvent($session->user_id, 'status.self_read', [
                'status_ids' => $ids->values(),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (status.self_read) failed: ' . $e->getMessage());
        }
        return $ids->count();
    }

    /**
     * Media that finished downloading after the message row was created —
     * patch media_url and broadcast so the CRM can render it.
     */
    public function messageMedia(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'messageId' => 'required|string',
                'mediaUrl' => 'required|string',
            ]);

            $session = $this->resolveSession($data['userId']);
            $query = WhatsAppMessage::where('message_id', $data['messageId']);
            if ($session) {
                $this->scopeToAccount($query, $session);
            }
            $message = $query->first()
                ?? WhatsAppMessage::where('message_id', $data['messageId'])->first();
            if (!$message) {
                // Status media arrives through the same event — statuses are
                // keyed by the same WhatsApp message id.
                $status = \App\Models\WhatsAppStatus::where('message_id', $data['messageId'])->first();
                if (!$status) {
                    // message.media can outrun the message.received insert
                    // when the CDN download resolves fast — park the URL and
                    // re-apply it once the row lands instead of losing it.
                    dispatch(\App\Jobs\ResolvePendingMediaJob::forMissingMessage(
                        $data['messageId'],
                        $data['mediaUrl'],
                        $session?->id
                    ))->delay(now()->addSeconds(5));
                    return response()->json(['success' => false, 'message' => 'Message not found'], 404);
                }
                $status->update(['media_url' => $data['mediaUrl']]);
                try {
                    event(new \App\Events\CrmRealtimeEvent($status->user_id, 'status.media', [
                        'status_id' => $status->id,
                        'media_url' => $data['mediaUrl'],
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('CRM broadcast (status.media) failed: ' . $e->getMessage());
                }
                return response()->json(['success' => true]);
            }

            $message->update(['media_url' => $data['mediaUrl']]);

            try {
                event(new \App\Events\CrmRealtimeEvent($message->user_id, 'message.media', [
                    'conversation_id' => $message->conversation_id,
                    'message_id' => $message->id,
                    'media_url' => $data['mediaUrl'],
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (message.media) failed: ' . $e->getMessage());
            }

            return response()->json(['success' => true]);
        } catch (\Exception $e) {
            Log::error("Error processing message media webhook: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Error processing webhook'], 500);
        }
    }

    /**
     * Typing indicators — broadcast to the CRM so agents see "يكتب الآن…".
     */
    public function chatstate(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'from' => 'nullable|string',
                'participant' => 'nullable|string',
                'state' => 'required|string',
            ]);

            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            // Resolve the conversation this chatstate belongs to so the CRM
            // only shows the indicator on the right thread.
            $chatJid = $data['from'] ?? null;
            if ($chatJid && str_ends_with($chatJid, '@lid')) {
                $chatJid = DB::table('whatsapp_lid_mappings')->where('lid', $chatJid)->value('pn') ?? $chatJid;
            }

            $conversation = $chatJid
                ? WhatsAppConversation::where('session_id', $session->id)
                    ->where('contact_jid', $chatJid)
                    ->first()
                : null;

            // Persist a short-lived flag per owner for the mobile pollers —
            // the realtime broadcast alone never reaches them. Entries
            // self-prune after ~12s of silence, and a landed incoming message
            // clears the flag in messageReceived().
            $typingKey = "crm_typing:owner:{$session->user_id}";
            $typing = array_filter(
                Cache::get($typingKey) ?: [],
                fn ($e) => ($e['t'] ?? 0) > now()->timestamp - 12
            );
            $typingBy = null;
            if ($conversation) {
                if ($data['state'] === 'composing') {
                    $typingBy = $this->typingSenderName($session, $conversation, $data['participant'] ?? null);
                    $typing[$conversation->id] = [
                        'by' => $typingBy,
                        't' => now()->timestamp,
                    ];
                } else {
                    unset($typing[$conversation->id]);
                }
            }
            $typing
                ? Cache::put($typingKey, $typing, now()->addMinutes(5))
                : Cache::forget($typingKey);

            try {
                event(new \App\Events\CrmRealtimeEvent($session->user_id, 'typing', [
                    'session_id' => $session->id,
                    'conversation_id' => $conversation?->id,
                    'chat_jid' => $chatJid,
                    'state' => $data['state'],
                    'by' => $typingBy,
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (typing) failed: ' . $e->getMessage());
            }

            return response()->json(['success' => true]);
        } catch (\Exception $e) {
            Log::error("Error processing chatstate webhook: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Error processing webhook'], 500);
        }
    }

    /**
     * Peer presence stanzas (available/unavailable) — only arrive for
     * contacts the engine presence-subscribed to. Stored on the conversation
     * so the CRM can show "متصل الآن" / "آخر ظهور".
     */
    public function presence(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'from' => 'required|string',
                'state' => 'required|string|in:available,unavailable',
                'last' => 'nullable|integer',
            ]);

            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            $chatJid = $data['from'];
            if (str_ends_with($chatJid, '@lid')) {
                $chatJid = DB::table('whatsapp_lid_mappings')->where('lid', $chatJid)->value('pn') ?? $chatJid;
            }

            $conversation = $this->findConversationByJid($session, $chatJid);
            if ($conversation) {
                $updates = ['presence' => $data['state']];
                if ($data['state'] === 'unavailable') {
                    // `last` = epoch seconds when the peer's privacy shares
                    // last-seen; otherwise the stanza's arrival IS the last
                    // moment they were online.
                    $updates['last_seen_at'] = !empty($data['last'])
                        ? \Carbon\Carbon::createFromTimestamp((int) $data['last'])
                        : now();
                } else {
                    $updates['last_seen_at'] = now();
                }
                $conversation->update($updates);

                try {
                    event(new \App\Events\CrmRealtimeEvent($session->user_id, 'presence', [
                        'session_id' => $session->id,
                        'conversation_id' => $conversation->id,
                        'chat_jid' => $conversation->contact_jid,
                        'state' => $data['state'],
                        'last_seen_at' => optional($conversation->last_seen_at)->toIso8601String(),
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('CRM broadcast (presence) failed: ' . $e->getMessage());
                }
            }

            return response()->json(['success' => true]);
        } catch (\Exception $e) {
            Log::error("Error processing presence webhook: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Error processing webhook'], 500);
        }
    }

    /**
     * Resolve a typing stanza's `participant` jid into a display name for
     * group chats — 1:1 chats need none (the contact title already says who).
     */
    private function typingSenderName(WhatsAppSession $session, WhatsAppConversation $conversation, ?string $participantJid): ?string
    {
        if (!str_contains((string) $conversation->contact_jid, '@g.us') || !$participantJid) {
            return null;
        }
        $digits = preg_replace('/\D/', '', (string) $participantJid);
        if (str_ends_with($participantJid, '@lid')) {
            $pn = DB::table('whatsapp_lid_mappings')->where('lid', $participantJid)->value('pn');
            if ($pn) {
                $digits = preg_replace('/\D/', '', (string) $pn);
            }
        }
        if (strlen($digits) < 5) {
            return null;
        }
        $name = \App\Models\CrmContact::where('owner_id', $session->user_id)
                ->where('phone_tail', substr($digits, -10))
                ->value('name')
            ?? DB::table('whatsapp_pushnames')->where('jid', "{$digits}@s.whatsapp.net")->value('pushname');
        return $name && preg_match('/[\p{L}\p{N}]/u', (string) $name) ? $name : "+{$digits}";
    }

    /** Push a delivery/read status change to the CRM realtime channel. */
    private function broadcastStatus(WhatsAppMessage $message): void
    {
        $convLast = null;
        if ($message->conversation_id) {
            $bumped = WhatsAppConversation::where('id', $message->conversation_id)
                ->where('last_message_at', '<=', $message->timestamp ?? $message->created_at)
                ->update(['last_message_status' => $message->status]);
            $convLast = $bumped ? $message->status : null;
        }
        try {
            event(new \App\Events\CrmRealtimeEvent($message->user_id, 'message.status', [
                'conversation_id' => $message->conversation_id,
                'message_id' => $message->id,
                'external_message_id' => $message->message_id,
                'status' => $message->status,
                'conversation_last_status' => $convLast,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (message.status) failed: ' . $e->getMessage());
        }
    }

    /**
     * Handle QR code generated webhook from WhatsApp service.
     */
    public function qrGenerated(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'qr' => 'required|string',
            ]);

            Log::info("QR code generated for user: {$data['userId']}");

            return response()->json([
                'success' => true,
                'message' => 'QR code received',
            ]);
        } catch (\Exception $e) {
            Log::error("Error processing QR generated webhook: " . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Error processing webhook',
                'error' => $e->getMessage(),
            ], 500);
        }
    }

    /**
     * Handle incoming emoji reaction webhook from WhatsApp engine.
     */
    public function messageReaction(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'targetMessageId' => 'required|string',
                'emoji' => 'nullable|string',
                'senderPhone' => 'nullable|string',
                'senderLid' => 'nullable|string',
                'fromMe' => 'nullable',
            ]);

            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            // Reactor identity: our own device echoes carry fromMe — store the
            // session's phone so the app recognizes/removes "أنت" reactions.
            // Group member reactions often arrive under a @lid sender instead
            // of the phone; resolve through whatsapp_lid_mappings so `from`
            // stays phone-shaped and matches contact/member lookups.
            $fromMe = filter_var($data['fromMe'] ?? false, FILTER_VALIDATE_BOOLEAN);
            $sender = trim($data['senderPhone'] ?? '');
            $senderLid = trim($data['senderLid'] ?? '');
            if ($fromMe) {
                $sender = $session->phone_number;
            } elseif ($senderLid !== '') {
                $mappedPn = DB::table('whatsapp_lid_mappings')->where('lid', $senderLid)->value('pn');
                if (is_string($mappedPn) && str_ends_with($mappedPn, '@s.whatsapp.net')) {
                    $sender = explode('@', $mappedPn)[0];
                }
            }

            // Prefer this account's copy: shared-group messages exist once per
            // member device and the reaction must land on the matching thread.
            $query = WhatsAppMessage::where(function ($q) use ($data) {
                $q->where('message_id', $data['targetMessageId'])
                  ->orWhere('id', $data['targetMessageId']);
            });
            $this->scopeToAccount($query, $session);
            $message = $query->first()
                ?? WhatsAppMessage::where(function ($q) use ($data) {
                    $q->where('message_id', $data['targetMessageId'])
                      ->orWhere('id', $data['targetMessageId']);
                })
                ->first();

            // Reactions keyed to status@broadcast target OUR story posts —
            // they land as a like/emoji in the viewers sheet, not a message.
            if (!$message && !$fromMe) {
                $statusRow = \App\Models\WhatsAppStatus::where('user_id', $session->user_id)
                    ->where('is_mine', true)
                    ->where('message_id', $data['targetMessageId'])
                    ->first();
                if ($statusRow) {
                    $vPhone = preg_replace('/\D/', '', $sender);
                    // Bare-lid digits (engines that never forwarded senderLid)
                    // resolve through the same map — one person, one row.
                    $lidPn = DB::table('whatsapp_lid_mappings')->where('lid', $vPhone . '@lid')->value('pn');
                    if (is_string($lidPn) && $lidPn !== '') {
                        $vPhone = preg_replace('/\D/', '', $lidPn);
                    }
                    if ($vPhone !== '') {
                        $emoji = trim((string) ($data['emoji'] ?? ''));
                        $viewer = \App\Models\WhatsAppStatusViewer::firstOrNew([
                            'status_id' => $statusRow->id,
                            'viewer_phone' => $vPhone,
                        ]);
                        if ($emoji !== '') {
                            $viewer->reaction = $emoji;
                            $viewer->liked_at = $viewer->liked_at ?: now();
                        } else {
                            // Empty reaction text = the viewer un-reacted.
                            $viewer->reaction = null;
                            $viewer->liked_at = null;
                        }
                        $viewer->save();
                        try {
                            event(new \App\Events\CrmRealtimeEvent($session->user_id, 'status.viewer', [
                                'status_id' => $statusRow->id,
                                'viewer_phone' => $vPhone,
                                'liked_at' => $viewer->liked_at?->toIso8601String(),
                                'reaction' => $viewer->reaction,
                                'viewers_count' => \App\Models\WhatsAppStatusViewer::where('status_id', $statusRow->id)->count(),
                            ]));
                        } catch (\Throwable $e) {
                            Log::debug('CRM broadcast (status.viewer) failed: ' . $e->getMessage());
                        }
                        // Push: someone reacted to MY status — WhatsApp shows
                        // this as a notification; silence here was one of the
                        // owner's explicit complaints.
                        if (($viewer->reaction ?? null) && $vPhone !== '' && $vPhone !== preg_replace('/\D/', '', (string) $session->phone_number)) {
                            try {
                                $reactorName = DB::table('whatsapp_pushnames')
                                    ->where('jid', $vPhone . '@s.whatsapp.net')
                                    ->value('pushname')
                                    ?: ('+' . $vPhone);
                                \App\Services\ExpoPushService::notifyIncoming(
                                    $session->user_id,
                                    $reactorName,
                                    'تفاعل ' . $viewer->reaction . ' مع حالتك',
                                    ['type' => 'msg.reaction', 'conversation_id' => '']
                                );
                            } catch (\Throwable $e) {
                                Log::debug('reaction push (status) failed: ' . $e->getMessage());
                            }
                        }
                    }
                    return response()->json(['success' => true, 'status' => true]);
                }
            }

            if ($message) {
                $reactions = is_array($message->reactions) ? $message->reactions : [];
                $emoji = trim($data['emoji'] ?? '');

                // All forms our own reaction may already be stored under —
                // the phone OR any of this account's @lid aliases — so a
                // stale lid-shaped entry gets matched, updated, and folded
                // back to the phone instead of lingering as a ghost "+lid".
                $selfKeys = [$sender];
                if ($fromMe) {
                    $ownLids = DB::table('whatsapp_lid_mappings')
                        ->where('pn', $session->phone_number . '@s.whatsapp.net')
                        ->pluck('lid')
                        ->map(fn($l) => explode('@', (string) $l)[0])
                        ->all();
                    $selfKeys = array_values(array_unique(array_merge($selfKeys, $ownLids)));
                }
                $matchesReactor = fn($r) => in_array($r['from'] ?? '', $selfKeys, true);

                if (empty($emoji)) {
                    $reactions = array_values(array_filter($reactions, fn($r) => !$matchesReactor($r)));
                } else {
                    $found = false;
                    foreach ($reactions as &$r) {
                        if ($matchesReactor($r)) {
                            $r['from'] = $sender;
                            $r['emoji'] = $emoji;
                            $r['timestamp'] = time();
                            $found = true;
                            break;
                        }
                    }
                    unset($r);
                    if (!$found) {
                        $reactions[] = [
                            'emoji' => $emoji,
                            'from' => $sender,
                            'timestamp' => time(),
                        ];
                    }
                }

                $message->update(['reactions' => $reactions]);

                // Push: a non-empty reaction landing on one of MY outgoing
                // messages — same card WhatsApp raises («فلان تفاعل 👍 مع…»).
                // Own echoes (fromMe) and un-reacts stay silent.
                if (!$fromMe && trim((string) ($data['emoji'] ?? '')) !== ''
                    && !$message->crm_hidden_at
                    && ($message->direction ?? '') === 'outgoing') {
                    try {
                        $conv = \App\Models\WhatsAppConversation::find($message->conversation_id);
                        if ($conv) {
                            $digits = preg_replace('/\D/', '', $sender);
                            $isGroupChat = str_ends_with((string) $conv->contact_jid, '@g.us');
                            $reactorName = $isGroupChat
                                ? (DB::table('whatsapp_pushnames')->where('jid', $digits . '@s.whatsapp.net')->value('pushname') ?: '+' . $digits)
                                : ($conv->contact_name ?: ($conv->contact_phone ? '+' . $conv->contact_phone : '+' . $digits));
                            $emojiNow = trim((string) ($data['emoji'] ?? ''));
                            $excerpt = mb_substr(trim((string) ($message->message ?? '')), 0, 60);
                            if ($excerpt === '') {
                                $excerpt = match ($message->message_type) {
                                    'image' => 'صورة',
                                    'video' => 'فيديو',
                                    'audio', 'voice' => 'تسجيل صوتي',
                                    'document' => 'ملف',
                                    'sticker' => 'ملصق',
                                    default => 'رسالتك',
                                };
                            }
                            $chatTitle = $isGroupChat && $conv->contact_name ? ' — ' . $conv->contact_name : '';
                            // Owner + assigned agent — reactions are softer
                            // than messages, no pool-wide fanout.
                            $reactTargets = collect([$session->user_id]);
                            if ($conv->assigned_agent_id) {
                                $reactTargets->push($conv->assigned_agent_id);
                            }
                            foreach ($reactTargets->filter()->unique() as $ruid) {
                                \App\Services\ExpoPushService::notifyIncoming(
                                    $ruid,
                                    $reactorName . $chatTitle,
                                    'تفاعل ' . $emojiNow . ' مع: ' . $excerpt,
                                    [
                                        'type' => 'msg.reaction',
                                        'conversation_id' => $conv->id,
                                        'conversation_title' => $conv->contact_name ?: ($conv->contact_phone ? '+' . $conv->contact_phone : $reactorName),
                                        'chat_jid' => $conv->contact_jid,
                                        'reactor_name' => $reactorName,
                                        'sender_name' => $isGroupChat ? $reactorName : '',
                                        'sender_jid' => (string) $sender,
                                        'session_id' => (string) $session->id,
                                        'message_ts' => (string) (now()->getTimestamp() * 1000),
                                        'is_group' => $isGroupChat ? '1' : '',
                                        'avatar' => '/api/crm/avatar/' . $conv->id,
                                    ]
                                );
                            }
                        }
                    } catch (\Throwable $e) {
                        Log::debug('reaction push failed: ' . $e->getMessage());
                    }
                }
            }

            return response()->json(['success' => true]);
        } catch (\Throwable $e) {
            Log::error('WhatsApp message reaction webhook error: ' . $e->getMessage());
            return response()->json(['success' => false, 'error' => $e->getMessage()], 500);
        }
    }

    /**
     * "System send" = an automated outgoing — static/AI auto-reply or a
     * scheduled message. No human ever looked at the chat, so the unread
     * badge must survive it. A NULL sent_by alone doesn't qualify (phone-app
     * sends are also NULL); the send must be traceable to an automation log.
     */
    private function outgoingIsSystemSend(WhatsAppMessage $m): bool
    {
        if ($m->sent_by_user_id) {
            return false;
        }
        return WhatsAppAutoReplyLog::where('outgoing_message_id', $m->id)->exists()
            || \App\Models\CrmScheduledMessage::where('sent_message_id', $m->id)->exists();
    }

    /**
     * Whether the conversation's newest outgoing row is a system send — the
     * badge-wipe paths use it to tell "human answered" from "robot echoed".
     */
    private function latestOutgoingIsSystemSend(WhatsAppConversation $conv): bool
    {
        $lastOut = WhatsAppMessage::where('conversation_id', $conv->id)
            ->where('direction', 'outgoing')
            ->orderByDesc('timestamp')
            ->orderByDesc('id')
            ->first(['id', 'sent_by_user_id']);
        return $lastOut ? $this->outgoingIsSystemSend($lastOut) : false;
    }

    /**
     * Human takeover for the seller bot: any outgoing message a human sent
     * (WhatsApp phone app, CRM UI, API, campaign — i.e. not flagged
     * autoReply and not a bot-authored row) pauses the bot on this chat for
     * `human_pause_minutes`. Each human message pushes the window out, so
     * the bot only resumes once the agent has actually stepped away. The
     * pause writes the shared ai_disabled_until gate — the seller bot
     * already honors it, and the legacy AI auto-reply does too.
     */
    private function pauseSellerBotForHumanReply(WhatsAppSession $session, WhatsAppConversation $conversation): void
    {
        try {
            $settings = \App\Models\SellerBotSetting::where('session_id', $session->id)
                ->where('is_enabled', true)
                ->first(['id', 'human_pause_minutes']);
            $minutes = (int) ($settings->human_pause_minutes ?? 15);
            if (!$settings || $minutes <= 0) {
                return;
            }
            $until = now()->addMinutes($minutes);
            // Never shorten an existing mute — a longer manual/AI handoff
            // already parked this chat further out.
            if ($conversation->ai_disabled_until && $conversation->ai_disabled_until->gt($until)) {
                $this->setSellerBotPausedBy($session, $conversation, 'owner');
                return;
            }
            $conversation->update(['ai_disabled_until' => $until]);
            $this->setSellerBotPausedBy($session, $conversation, 'owner');
        } catch (\Throwable $e) {
            Log::debug('seller-bot human pause failed: ' . $e->getMessage());
        }
    }

    private function setSellerBotPausedBy(WhatsAppSession $session, WhatsAppConversation $conversation, ?string $by): void
    {
        try {
            $state = \App\Models\SellerBotConversation::where('whatsapp_conversation_id', $conversation->id)->first();
            if (!$state && $by === null) {
                return;
            }
            if (!$state) {
                $state = \App\Models\SellerBotConversation::create([
                    'user_id' => $session->user_id,
                    'session_id' => $session->id,
                    'whatsapp_conversation_id' => $conversation->id,
                    'state' => \App\Models\SellerBotConversation::STATE_IDLE,
                    'collected' => [],
                    'memory' => [],
                ]);
            }
            $mem = is_array($state->memory) ? $state->memory : [];
            if ($by === null) {
                unset($mem['paused_by']);
            } else {
                $mem['paused_by'] = $by;
            }
            $state->update(['memory' => $mem]);
        } catch (\Throwable $e) {
            Log::debug('seller-bot paused_by update failed: ' . $e->getMessage());
        }
    }

    /**
     * Should a fromMe stanza with no stored row pause the seller bot?
     * Two machine-send shapes must not count as "the owner is typing":
     *  - self-echo: an engine/job send bounced back before its message_id
     *    was stored — identical body went out moments ago.
     *  - instant templated sends (WhatsApp Business greeting/away texts,
     *    storefront auto-replies): they fire seconds after the customer's
     *    message — far faster than a human can read and type.
     */
    private function fromMeLooksHumanReply(WhatsAppConversation $conversation, string $body): bool
    {
        if ($body !== '' && WhatsAppMessage::where('conversation_id', $conversation->id)
            ->where('direction', 'outgoing')
            ->where('created_at', '>=', now()->subMinutes(2))
            ->where('message', $body)
            ->exists()) {
            return false;
        }
        $lastIn = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->where('direction', 'incoming')
            ->max('created_at');
        if ($lastIn && \Carbon\Carbon::parse($lastIn)->gt(now()->subSeconds(5))) {
            return false;
        }
        return true;
    }

    /**
     * Anti-delete: the contact used "delete for everyone". The row stays —
     * we only stamp revoked_at and push a realtime badge so agents can see
     * what was deleted and when.
     */
        /** "Read on the phone" app-state patch → sync the CRM unread badge. */
        /** "Archived on the phone" app-state patch → hide it in the CRM too. */
        /** "Pinned on the phone" app-state patch → float it in the CRM list too. */
    public function chatPinned(Request $request)
    {
        $data = $request->validate(['userId' => 'nullable', 'jid' => 'required|string', 'pinned' => 'nullable|boolean']);
        $session = !empty($data['userId']) ? $this->resolveSession((string) $data['userId']) : null;
        if (!empty($data['userId']) && !$session) {
            return response()->json(['success' => false, 'message' => 'Session not found'], 404);
        }
        $conv = $this->findConversationByJid($session, $data['jid']);
        if ($conv) {
            $pinned = (bool) ($data['pinned'] ?? true);
            $conv->update(['is_pinned' => $pinned, 'pinned_at' => $pinned ? now() : null]);
        }
        return response()->json(['success' => true]);
    }

    public function chatArchived(Request $request)
    {
        $data = $request->validate(['userId' => 'nullable', 'jid' => 'required|string', 'archived' => 'nullable|boolean']);
        $session = !empty($data['userId']) ? $this->resolveSession((string) $data['userId']) : null;
        if (!empty($data['userId']) && !$session) {
            return response()->json(['success' => false, 'message' => 'Session not found'], 404);
        }
        $conv = $this->findConversationByJid($session, $data['jid']);
        if ($conv) {
            $conv->update(['archived_at' => ($data['archived'] ?? true) ? now() : null]);
        }
        return response()->json(['success' => true]);
    }

    private function findConversationByJid(?WhatsAppSession $session, string $rawJid, ?string $lidJid = null): ?WhatsAppConversation
    {
        $jid = preg_replace('/:\d+@/', '@', $rawJid);
        $lidClean = $lidJid ? preg_replace('/:\d+@/', '@', $lidJid) : null;
        if ($lidClean && str_ends_with($lidClean, '@lid') && str_ends_with($jid, '@s.whatsapp.net')) {
            DB::table('whatsapp_lid_mappings')->upsert(
                ['lid' => $lidClean, 'pn' => $jid, 'updated_at' => now(), 'created_at' => now()],
                ['lid'],
                ['pn', 'updated_at']
            );
        }

        $cands = array_filter([$jid, $lidClean]);
        $cands[] = str_ends_with($jid, '@lid')
            ? (DB::table('whatsapp_lid_mappings')->where('lid', $jid)->value('pn') ?? $jid)
            : (DB::table('whatsapp_lid_mappings')->where('pn', $jid)->value('lid') ?? $jid);
        $digits = preg_replace('/\D/', '', explode('@', $jid)[0]);
        $isGroup = str_contains($jid, '@g.us');
        if (!$isGroup && $digits) {
            $cands[] = $digits . '@s.whatsapp.net';
            $cands[] = $digits . '@lid';
        }
        $cands = array_values(array_unique(array_filter($cands)));

        $conv = WhatsAppConversation::query()
            ->when($session, fn ($q, $s) => $q->where('session_id', $s->id))
            ->whereIn('contact_jid', $cands)
            ->first();

        if (!$conv && !$isGroup && $digits && !str_ends_with($jid, '@lid')) {
            $conv = WhatsAppConversation::query()
                ->when($session, fn ($q, $s) => $q->where('session_id', $s->id))
                ->where('contact_phone', $digits)
                ->first();
        }

        return $conv;
    }

    /**
     * Re-home a conversation orphaned by a deleted session (the FK nulls
     * session_id so every session-scoped query misses it forever) when the
     * SAME phone number comes back under a new session row. A live twin that
     * formed while the device was gone absorbs the orphan's full history;
     * otherwise the orphan is adopted onto this session — either way the
     * thread continues instead of forking a context-free duplicate.
     */
    private function adoptOrphanedConversation(WhatsAppSession $session, string $jid, ?string $phone, ?WhatsAppConversation $found): ?WhatsAppConversation
    {
        $orphan = WhatsAppConversation::where('user_id', $session->user_id)
            ->whereNull('session_id')
            ->where(function ($q) use ($jid, $phone) {
                $q->where('contact_jid', $jid);
                if ($phone) {
                    $q->orWhere('contact_phone', $phone);
                }
            })
            // Only chats from the same device number may reattach — a
            // conversation orphaned off a different phone is a different
            // account's thread even when the contact is the same person.
            ->where(function ($q) use ($session) {
                $q->whereNull('archived_device_phone')
                  ->orWhere('archived_device_phone', preg_replace('/\D/', '', (string) $session->phone_number));
            })
            ->first();

        if (!$orphan) {
            return $found;
        }
        if ($found) {
            app(WhatsAppLidResolver::class)->mergeConversationInto($found, $orphan);
            return $found->fresh() ?? $found;
        }
        try {
            $orphan->update(['session_id' => $session->id]);
        } catch (\Illuminate\Database\QueryException $e) {
            // A parallel webhook created a same-jid row under this session
            // mid-flight — continue that chat instead of dying on the 1062.
            return WhatsAppConversation::where('session_id', $session->id)
                ->where('contact_jid', $orphan->contact_jid)
                ->first() ?? $found;
        }
        return $orphan;
    }

    private function broadcastConvReadUpdate(WhatsAppConversation $conv): void
    {
        try {
            $fresh = $conv->fresh(['assignedAgent:id,name', 'resolvedBy:id,name', 'lastOutgoingUser:id,name', 'transferredBy:id,name']);
            if (!$fresh) {
                return;
            }
            event(new \App\Events\CrmRealtimeEvent($fresh->user_id, 'conversation.update', [
                'conversation' => array_merge(
                    $fresh->only([
                        'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                        'contact_avatar', 'last_message', 'last_message_at',
                        'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                        'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                        'rating', 'rating_note', 'last_outgoing_user_id',
                        'transferred_by', 'transferred_at', 'transfer_count',
                        'presence', 'last_seen_at', 'snoozed_until', 'snoozed_by',
                    ]),
                    [
                        'assigned_agent' => $fresh->assignedAgent ? [
                            'id' => $fresh->assignedAgent->id,
                            'name' => $fresh->assignedAgent->name,
                        ] : null,
                        'resolved_by_agent' => $fresh->resolvedBy ? [
                            'id' => $fresh->resolvedBy->id,
                            'name' => $fresh->resolvedBy->name,
                        ] : null,
                        'last_outgoing_user' => $fresh->lastOutgoingUser ? [
                            'id' => $fresh->lastOutgoingUser->id,
                            'name' => $fresh->lastOutgoingUser->name,
                        ] : null,
                        'transferred_by_agent' => $fresh->transferredBy ? [
                            'id' => $fresh->transferredBy->id,
                            'name' => $fresh->transferredBy->name,
                        ] : null,
                    ]
                ),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (chat-read) failed: ' . $e->getMessage());
        }
    }

    public function chatRead(Request $request)
    {
        $data = $request->validate([
            'userId' => 'nullable',
            'jid' => 'nullable|string',
            'lidJid' => 'nullable|string',
            'read' => 'nullable|boolean',
            'lastMessageTimestamp' => 'nullable|integer',
            'reconcile' => 'nullable|boolean',
            'reads' => 'nullable|array',
        ]);

        $session = !empty($data['userId']) ? $this->resolveSession((string) $data['userId']) : null;
        if (!empty($data['userId']) && !$session) {
            return response()->json(['success' => false, 'message' => 'Session not found'], 404);
        }

        // Batch full reconciliation from regular_low app-state replay
        if (!empty($data['reconcile']) && is_array($data['reads'] ?? null)) {
            $updated = 0;
            if ($session) {
                // Any chat whose latest message was sent by us cannot still be unread —
                // UNLESS that send was a robot: auto-replies and scheduled
                // sends mark the phone read without a human ever seeing the
                // customer's messages, so the badge must survive them.
                $outgoingStuck = WhatsAppConversation::where('session_id', $session->id)
                    ->where('unread_count', '>', 0)
                    ->where('last_message_direction', 'outgoing')
                    ->get();
                foreach ($outgoingStuck as $oc) {
                    if ($this->latestOutgoingIsSystemSend($oc)) {
                        continue;
                    }
                    $oc->update(['unread_count' => 0]);
                    $this->broadcastConvReadUpdate($oc);
                    $updated++;
                }
            }

            foreach ($data['reads'] as $item) {
                if (empty($item['jid'])) {
                    continue;
                }
                // Phone marked the status thread read on another device —
                // stamp viewed_at on unseen incoming statuses so the CRM
                // viewer opens each ring at its first UNSEEN story.
                if (str_ends_with((string) $item['jid'], '@broadcast')) {
                    if (($item['read'] ?? true) !== false && $session) {
                        $rts = (int) ($item['lastMessageTimestamp'] ?? 0);
                        if ($rts > 100000000000) {
                            $rts = intdiv($rts, 1000);
                        }
                        $updated += $this->markBroadcastStatusesRead($session, $rts);
                    }
                    continue;
                }
                $conv = $this->findConversationByJid($session, (string) $item['jid'], $item['lidJid'] ?? null);
                if (!$conv) {
                    continue;
                }
                $isRead = ($item['read'] ?? true) !== false;
                $readTs = (int) ($item['lastMessageTimestamp'] ?? 0);
                if ($readTs > 100000000000) {
                    $readTs = intdiv($readTs, 1000);
                }

                if ($isRead && (int) $conv->unread_count > 0) {
                    $newUnread = (int) $conv->unread_count;
                    if ($conv->last_message_direction === 'outgoing'
                        && $this->latestOutgoingIsSystemSend($conv)) {
                        // A system send manufactured this "read" — no human
                        // saw the customer's messages, the badge stands.
                    } elseif ($conv->last_message_direction === 'outgoing') {
                        $newUnread = 0;
                    } elseif ($readTs > 0) {
                        $convLastTs = $conv->last_message_at ? $conv->last_message_at->getTimestamp() : 0;
                        if ($convLastTs <= $readTs + 5) {
                            $newUnread = 0;
                        } else {
                            $afterCount = WhatsAppMessage::where('conversation_id', $conv->id)
                                ->where('direction', 'incoming')
                                ->where('timestamp', '>', \Carbon\Carbon::createFromTimestamp($readTs + 2))
                                ->count();
                            $newUnread = min((int) $conv->unread_count, $afterCount);
                        }
                    }
                    if ($newUnread !== (int) $conv->unread_count) {
                        $conv->update(['unread_count' => $newUnread]);
                        $this->broadcastConvReadUpdate($conv);
                        $updated++;
                    }
                } elseif (!$isRead && (int) $conv->unread_count === 0 && $readTs > 0) {
                    $convLastTs = $conv->last_message_at ? $conv->last_message_at->getTimestamp() : 0;
                    if ($conv->last_message_direction !== 'outgoing' && $readTs >= $convLastTs - 5) {
                        $conv->update(['unread_count' => 1]);
                        $this->broadcastConvReadUpdate($conv);
                        $updated++;
                    }
                }
            }

            return response()->json(['success' => true, 'updated' => $updated]);
        }

        if (empty($data['jid'])) {
            return response()->json(['success' => true]);
        }

        // Same broadcast-thread read via the live (non-reconcile) path.
        if (str_ends_with($data['jid'], '@broadcast') && ($data['read'] ?? true)) {
            $ts = (int) ($data['lastMessageTimestamp'] ?? 0);
            if ($ts > 100000000000) {
                $ts = intdiv($ts, 1000);
            }
            $this->markBroadcastStatusesRead($session, $ts);
            return response()->json(['success' => true]);
        }

        $conv = $this->findConversationByJid($session, $data['jid'], $data['lidJid'] ?? null);
        if ($conv) {
            $newUnread = ($data['read'] ?? true) ? 0 : max(1, (int) $conv->unread_count);
            if ((int) $conv->unread_count !== $newUnread) {
                $conv->update(['unread_count' => $newUnread]);
                $this->broadcastConvReadUpdate($conv);
            }
        }
        return response()->json(['success' => true]);
    }

public function messageRevoked(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'messageId' => 'required|string',
                'fromMe' => 'nullable|boolean',
                'from' => 'nullable|string',
            ]);

            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            // A revoke against status@broadcast deletes a status item, not a
            // chat message — stamp deleted_at and keep the row (anti-delete).
            if (str_ends_with((string) ($data['from'] ?? ''), '@broadcast')) {
                $status = \App\Models\WhatsAppStatus::where('user_id', $session->user_id)
                    ->where('message_id', $data['messageId'])
                    ->first();
                if ($status && !$status->deleted_at) {
                    $status->update(['deleted_at' => now()]);
                    try {
                        event(new \App\Events\CrmRealtimeEvent($status->user_id, 'status.deleted', [
                            'status_id' => $status->id,
                            'poster_phone' => $status->poster_phone,
                        ]));
                    } catch (\Throwable $e) {
                        Log::debug('CRM broadcast (status.deleted) failed: ' . $e->getMessage());
                    }
                }
                return response()->json(['success' => true, 'matched' => (bool) $status]);
            }

            // resolveSession returns the user's newest session — the revoked
            // message may live on another device row, so widen the match to
            // any session owned by this user when the strict lookup misses.
            $message = WhatsAppMessage::where('session_id', $session->id)
                ->where('message_id', $data['messageId'])
                ->first()
                ?? WhatsAppMessage::where('user_id', $session->user_id)
                    ->where('message_id', $data['messageId'])
                    ->first();

            if (!$message) {
                // Revoke may still target a status even without a broadcast
                // remoteJid (older engine payloads lack `from`).
                $status = \App\Models\WhatsAppStatus::where('user_id', $session->user_id)
                    ->where('message_id', $data['messageId'])
                    ->first();
                if ($status && !$status->deleted_at) {
                    $status->update(['deleted_at' => now()]);
                    try {
                        event(new \App\Events\CrmRealtimeEvent($status->user_id, 'status.deleted', [
                            'status_id' => $status->id,
                            'poster_phone' => $status->poster_phone,
                        ]));
                    } catch (\Throwable $e) {
                        Log::debug('CRM broadcast (status.deleted) failed: ' . $e->getMessage());
                    }
                }
                return response()->json(['success' => true, 'matched' => (bool) $status]);
            }

            if (!$message->revoked_at) {
                $message->update(['revoked_at' => now()]);
                if (!$message->crm_hidden_at) {
                    try {
                        event(new \App\Events\CrmRealtimeEvent($message->user_id, 'message.revoked', [
                            'message_id' => $message->id,
                            'external_message_id' => $message->message_id,
                            'conversation_id' => $message->conversation_id,
                            'revoked_at' => $message->revoked_at?->toISOString(),
                        ]));
                    } catch (\Throwable $e) {
                        Log::debug('CRM broadcast (revoked) failed: ' . $e->getMessage());
                    }
                }
            }

            return response()->json(['success' => true, 'matched' => true]);
        } catch (\Throwable $e) {
            Log::error('WhatsApp message revoked webhook error: ' . $e->getMessage());
            return response()->json(['success' => false, 'error' => $e->getMessage()], 500);
        }
    }

    /**
     * Bulk-import a WhatsApp history-sync chunk pushed by the engine.
     * Idempotent — conversations and messages are upserted, so repeated or
     * overlapping chunks merge cleanly.
     */
    /**
     * On-demand sticker bootstrap pull — the phone answered
     * SEND_RECENT_STICKER_BOOTSTRAP and the engine downloaded every webp to
     * local media. Ingest into the tenant sticker library as favorites.
     */
    public function stickersSync(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'stickers' => 'nullable|array',
            ]);
            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }
            $imported = 0;
            if (!empty($data['stickers']) && ($ownerUser = \App\Models\User::find($session->user_id))) {
                $lib = app(\App\Services\CrmStickerLibrary::class);
                foreach ($data['stickers'] as $s) {
                    $mediaUrl = is_array($s) ? ($s['mediaUrl'] ?? null) : null;
                    if (!$mediaUrl) {
                        continue;
                    }
                    $sticker = $lib->capture($ownerUser, (string) $mediaUrl, null);
                    if ($sticker) {
                        if (!$sticker->favorite) {
                            $sticker->favorite = true;
                            $sticker->save();
                        }
                        $imported++;
                    }
                }
            }
            return response()->json(['success' => true, 'imported' => $imported]);
        } catch (\Throwable $e) {
            Log::warning('stickers-sync ingest failed: ' . $e->getMessage());
            return response()->json(['success' => false], 500);
        }
    }

    public function historySync(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'syncType' => 'nullable|integer',
                'chunkOrder' => 'nullable|integer',
                'progress' => 'nullable|integer',
                'requestId' => 'nullable|string',
                'pushnames' => 'nullable|array',
                'lidMappings' => 'nullable|array',
                'pastParticipants' => 'nullable|array',
                'conversations' => 'nullable|array',
                'stickers' => 'nullable|array',
            ]);

            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                Log::warning("WhatsApp history sync: no session for {$data['userId']}");
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            // Persist fresh LID→PN mappings (accepts both the engine's
            // synthesized {lid, pn} shape and the raw proto {lidJid, pnJid}
            // shape), then load the full table so conversations keyed under
            // a LID resolve to their phone number.
            foreach (($data['lidMappings'] ?? []) as $m) {
                $lid = $m['lid'] ?? $m['lidJid'] ?? null;
                $pn = $m['pn'] ?? $m['pnJid'] ?? null;
                if ($lid && $pn) {
                    DB::table('whatsapp_lid_mappings')->upsert(
                        ['lid' => $lid, 'pn' => $pn, 'updated_at' => now(), 'created_at' => now()],
                        ['lid'],
                        ['pn', 'updated_at']
                    );
                }
            }
            $lidToPn = DB::table('whatsapp_lid_mappings')->pluck('pn', 'lid')->toArray();
            $pnToLid = array_flip($lidToPn);

            // Sticker favorites synced from the phone (pairing bootstrap) —
            // engine already downloaded the tiny webps; dedupe into the
            // tenant library. Favorites outrank chat-captured recents.
            if (!empty($data['stickers']) && ($ownerUser = \App\Models\User::find($session->user_id))) {
                $lib = app(\App\Services\CrmStickerLibrary::class);
                foreach ($data['stickers'] as $s) {
                    $mediaUrl = is_array($s) ? ($s['mediaUrl'] ?? null) : null;
                    if (!$mediaUrl) {
                        continue;
                    }
                    $sticker = $lib->capture($ownerUser, (string) $mediaUrl, null);
                    if ($sticker && !$sticker->favorite) {
                        $sticker->favorite = true;
                        $sticker->save();
                    }
                }
            }

            // Group "past participants" (who left / got removed — WhatsApp's
            // 60-day history) ships once per sync on the first chunk; store
            // it on the group conversation so the CRM group-info panel and
            // the members export can show previous members too.
            foreach (($data['pastParticipants'] ?? []) as $g) {
                $gJid = $g['groupJid'] ?? null;
                $members = collect($g['members'] ?? [])
                    ->filter(fn ($m) => !empty($m['jid']))
                    ->map(fn ($m) => [
                        'jid' => $m['jid'],
                        'leave_reason' => (int) ($m['leaveReason'] ?? 0),
                        'leave_ts' => (int) ($m['leaveTs'] ?? 0),
                    ])
                    ->values()
                    ->all();
                if ($gJid && $members) {
                    WhatsAppConversation::where('session_id', $session->id)
                        ->where('contact_jid', $gJid)
                        ->update(['group_past_participants' => json_encode($members)]);
                }
            }

            // Pushnames travel in their own PUSH_NAME chunk that races the
            // conversation chunks — whichever lands first must not leave chats
            // showing "+number" until unrelated traffic renames them. Persist
            // every name so later chunks resolve contacts from the table.
            $pushnames = [];
            $freshPushnames = [];
            foreach (($data['pushnames'] ?? []) as $p) {
                if (!empty($p['jid']) && !empty($p['pushname'])) {
                    $pushnames[$p['jid']] = $p['pushname'];
                    $freshPushnames[$p['jid']] = $p['pushname'];
                }
            }
            if ($freshPushnames) {
                $rows = [];
                foreach ($freshPushnames as $pj => $pn) {
                    $rows[] = [
                        'jid' => $pj,
                        'pushname' => mb_substr($pn, 0, 190),
                        'created_at' => now(),
                        'updated_at' => now(),
                    ];
                }
                foreach (array_chunk($rows, 500) as $chunk) {
                    DB::table('whatsapp_pushnames')->upsert($chunk, ['jid'], ['pushname', 'updated_at']);
                }
            }

            // Names stored by earlier chunks still resolve this chunk's
            // conversations — including through the contact's LID↔PN alias.
            $lookupJids = collect($data['conversations'] ?? [])
                ->flatMap(fn ($c) => [$c['jid'] ?? null, $c['lidJid'] ?? null])
                ->filter()
                ->flatMap(fn ($j) => [$j, $lidToPn[$j] ?? null, $pnToLid[$j] ?? null])
                ->filter()
                ->unique()
                ->values();
            if ($lookupJids->isNotEmpty()) {
                $stored = DB::table('whatsapp_pushnames')
                    ->whereIn('jid', $lookupJids)
                    ->pluck('pushname', 'jid');
                foreach ($stored as $sj => $sn) {
                    if (!isset($pushnames[$sj])) {
                        $pushnames[$sj] = $sn;
                    }
                    $alt = str_ends_with($sj, '@lid') ? ($lidToPn[$sj] ?? null) : ($pnToLid[$sj] ?? null);
                    if ($alt && !isset($pushnames[$alt])) {
                        $pushnames[$alt] = $sn;
                    }
                }
            }

            $imported = 0;
            $convsSeen = 0;

            // INITIAL_STATUS_V3 chunks carry statuses as raw messages (not
            // inside a conversation wrapper) — each is one story item.
            foreach (($data['statusMessages'] ?? []) as $m) {
                if (empty($m['id'])) continue;
                $posterJid = $m['participant'] ?? null;
                $posterPn = $posterJid ? ($lidToPn[$posterJid] ?? $posterJid) : null;
                $isLidPoster = $posterJid && str_ends_with($posterJid, '@lid');
                $this->recordStatus($session, [
                    'fromMe' => !empty($m['fromMe']),
                    'senderPhone' => preg_replace('/\D/', '', explode('@', (string) ($posterPn ?: $posterJid))[0]),
                    'senderLid' => $isLidPoster ? $posterJid : null,
                    'senderName' => $m['pushName'] ?? ($posterJid ? ($pushnames[$posterJid] ?? null) : null),
                    'body' => $m['body'] ?? '',
                    'type' => $m['type'] ?? 'text',
                    'mimeType' => $m['media']['mimetype'] ?? null,
                    'mediaMeta' => !empty($m['media']['mediaKey']) ? array_filter([
                        'mediaKey' => $m['media']['mediaKey'] ?? null,
                        'directPath' => $m['media']['directPath'] ?? null,
                        'url' => $m['media']['url'] ?? null,
                        'mimetype' => $m['media']['mimetype'] ?? null,
                        'fileName' => $m['media']['fileName'] ?? null,
                        'type' => $m['type'] ?? null,
                    ]) : null,
                    'messageId' => $m['id'],
                    'msgTimestamp' => $m['timestamp'] ?? null,
                    'mentionedJids' => !empty($m['mentionedJids']) ? array_values($m['mentionedJids']) : null,
                ]);
            }

            foreach (($data['conversations'] ?? []) as $conv) {
                $jid = $conv['jid'] ?? null;
                if (!$jid || str_contains($jid, '@newsletter')) {
                    continue;
                }
                // Status updates sync as a `status@broadcast` "conversation" —
                // each message is one story item posted by `participant`.
                if (str_ends_with($jid, '@broadcast')) {
                    foreach (($conv['messages'] ?? []) as $m) {
                        if (empty($m['id'])) continue;
                        $posterJid = $m['participant'] ?? null;
                        $posterPn = $posterJid ? ($lidToPn[$posterJid] ?? $posterJid) : null;
                        $isLidPoster = $posterJid && str_ends_with($posterJid, '@lid');
                        $this->recordStatus($session, [
                            'fromMe' => !empty($m['fromMe']),
                            'senderPhone' => preg_replace('/\D/', '', explode('@', (string) ($posterPn ?: $posterJid))[0]),
                            'senderLid' => $isLidPoster ? $posterJid : null,
                            'senderName' => $m['pushName'] ?? ($posterJid ? ($pushnames[$posterJid] ?? null) : null),
                            'body' => $m['body'] ?? '',
                            'type' => $m['type'] ?? 'text',
                            'mimeType' => $m['media']['mimetype'] ?? null,
                            'mediaMeta' => !empty($m['media']['mediaKey']) ? array_filter([
                                'mediaKey' => $m['media']['mediaKey'] ?? null,
                                'directPath' => $m['media']['directPath'] ?? null,
                                'url' => $m['media']['url'] ?? null,
                                'mimetype' => $m['media']['mimetype'] ?? null,
                                'fileName' => $m['media']['fileName'] ?? null,
                                'type' => $m['type'] ?? null,
                            ]) : null,
                            'messageId' => $m['id'],
                            'msgTimestamp' => $m['timestamp'] ?? null,
                            'mentionedJids' => !empty($m['mentionedJids']) ? array_values($m['mentionedJids']) : null,
                        ]);
                    }
                    continue;
                }

                $isGroup = str_contains($jid, '@g.us');
                $convsSeen++;
                $phoneJid = $lidToPn[$jid] ?? $jid;
                $phone = preg_replace('/\D/', '', explode('@', $phoneJid)[0]);
                $msgs = array_values(array_filter($conv['messages'] ?? [], fn ($m) => !empty($m['id'])));
                // Chunks stream newest-first — insert in chronological order
                // so row ids track time within each chunk as far as possible.
                usort($msgs, fn ($a, $b) => ($a['timestamp'] ?? 0) <=> ($b['timestamp'] ?? 0));

                $name = $conv['name']
                    ?? $pushnames[$jid]
                    ?? $pushnames[$phoneJid]
                    ?? (!empty($conv['lidJid']) ? ($pushnames[$conv['lidJid']] ?? null) : null)
                    ?? null;
                if (!$name && !$isGroup) {
                    foreach (array_reverse($msgs) as $m) {
                        if (!empty($m['pushName']) && empty($m['fromMe'])) {
                            $name = $m['pushName'];
                            break;
                        }
                    }
                }

                $conversation = WhatsAppConversation::where('session_id', $session->id)
                    ->where('contact_jid', $jid)
                    ->first();
                // Same contact under a different JID form (the phone is
                // resolved from the lid→pn map above) — continue that chat.
                if (!$conversation && $phone && !$isGroup) {
                    $conversation = WhatsAppConversation::where('session_id', $session->id)
                        ->where('contact_phone', $phone)
                        ->first();
                }
                // Chats orphaned when this device's old session row was
                // deleted keep NULL session_id — no session-scoped lookup can
                // ever find them. Reattach the same-number orphan (or fold it
                // into a live twin) instead of forking a fresh empty chat.
                $conversation = $this->adoptOrphanedConversation(
                    $session, $jid, $isGroup ? null : ($phone ?: null), $conversation
                );
                if (!$conversation) {
                    try {
                        $conversation = WhatsAppConversation::create([
                            'session_id' => $session->id,
                            'contact_jid' => $jid,
                            'user_id' => $session->user_id,
                            'contact_phone' => $phone,
                            'contact_name' => $name ?: ($isGroup ? 'مجموعة' : '+' . $phone),
                            // Must stay null: seeding now() would outrank every real
                            // history timestamp below and leave the chat ordered by
                            // import time instead of its last message.
                            'last_message_at' => null,
                        ]);
                    } catch (\Illuminate\Database\QueryException $e) {
                        // A live webhook created the same chat mid-sync —
                        // adopt its row.
                        $conversation = WhatsAppConversation::where('session_id', $session->id)
                            ->where('contact_jid', $jid)
                            ->first()
                            ?? WhatsAppConversation::where('session_id', $session->id)
                                ->where('contact_phone', $phone)
                                ->first();
                        if (!$conversation) {
                            throw $e;
                        }
                    }
                }

                // Dedupe PN/LID twins: the same contact can exist as both
                // 2010..@s.whatsapp.net and 4014..@lid — merge the twin rows
                // into this one so one person stays one conversation.
                $lidResolver = app(WhatsAppLidResolver::class);
                if (!empty($conv['lidJid'])) {
                    $lidResolver->mergeLidConversation($session, $conv['lidJid'], $conversation);
                }
                $lidResolver->mergeTwinsFor($session, $conversation->fresh() ?? $conversation);
                // Merges above save() newer twin fields (incl. last_message_at)
                // straight to the row — reload so the timestamp guard below
                // never regresses them with an older chunk value.
                $conversation = $conversation->fresh() ?? $conversation;

                $convUpdates = [];
                $reopened = false;
                if ($name && $conversation->contact_name !== $name) {
                    $convUpdates['contact_name'] = $name;
                }
                // WhatsApp @username travels on the Conversation record — it
                // replaces the bare phone number in the chat list.
                $peerUsername = $conv['username'] ?? null;
                if ($peerUsername && $conversation->contact_username !== $peerUsername) {
                    $convUpdates['contact_username'] = $peerUsername;
                }
                if ($phone && $conversation->contact_phone !== $phone) {
                    $convUpdates['contact_phone'] = $phone;
                }
                if (empty($conversation->contact_country)) {
                    $histCountry = \App\Services\GeoLocator::countryFromPhone($phone);
                    if ($histCountry) {
                        $convUpdates['contact_country'] = $histCountry;
                    }
                }
                $lastMsg = collect($msgs)->sortByDesc('timestamp')->first();
                // Conversation-level fallback travels in milliseconds on some
                // proto versions — normalize to seconds before Carbon sees it.
                $fallbackTs = $conv['lastMsgTimestamp'] ?? null;
                if ($fallbackTs && $fallbackTs > 100000000000) {
                    $fallbackTs = intdiv((int) $fallbackTs, 1000);
                }
                $newestTs = $lastMsg['timestamp'] ?? $fallbackTs;
                $preClearHistoryReplay = (bool) ($conversation->cleared_before
                    && (!$newestTs || \Carbon\Carbon::createFromTimestamp((int) $newestTs)->lt($conversation->cleared_before)));
                if ($newestTs && !$preClearHistoryReplay) {
                    $newest = \Carbon\Carbon::createFromTimestamp((int) $newestTs);
                    if (!$conversation->last_message_at || $newest->gt($conversation->last_message_at)) {
                        $convUpdates['last_message_at'] = $newest;
                        if ($lastMsg) {
                            $convUpdates['last_message'] = ($lastMsg['body'] ?? '') ?: '[' . ($lastMsg['type'] ?? 'other') . ']';
                            $convUpdates['last_message_type'] = $lastMsg['type'] ?? 'other';
                            $convUpdates['last_message_direction'] = !empty($lastMsg['fromMe']) ? 'outgoing' : 'incoming';
                            // proto WebMessageInfoStatus: 2=SERVER_ACK,
                            // 3=DELIVERY_ACK, 4=READ, 5=PLAYED — >=4, not >=5,
                            // or synced read messages show gray ✓✓ forever.
                            $convUpdates['last_message_status'] = !empty($lastMsg['fromMe'])
                                ? (((int) ($lastMsg['status'] ?? 2)) >= 4
                                    ? WhatsAppMessage::STATUS_READ
                                    : (((int) ($lastMsg['status'] ?? 2)) >= 3
                                        ? WhatsAppMessage::STATUS_DELIVERED
                                        : WhatsAppMessage::STATUS_SENT))
                                : WhatsAppMessage::STATUS_DELIVERED;
                        }
                    }
                }
                // Phone-side truth: a chat the owner read on the WhatsApp app
                // carries unreadCount 0 in the sync payload. Lowering our
                // counter is safe only when this chunk is at least as fresh as
                // what we already store — a stale chunk must never erase a
                // live unread badge. ON_DEMAND chunks (syncType 6) are the
                // exception: the phone generates them at request time, so
                // their unreadCount is the phone's CURRENT state by
                // definition — apply it unconditionally. This is what lets the
                // per-chat reconcile pull fix badges read long ago (whose
                // markChatAsRead mutations WhatsApp already garbage-collected).
                $isOnDemandChunk = (int) ($data['syncType'] ?? -1) === 6;
                if (!$preClearHistoryReplay && isset($conv['unreadCount'])) {
                    $syncUnread = (int) $conv['unreadCount'];
                    $storedUnread = (int) ($conversation->unread_count ?? 0);
                    $chunkIsFresh = $isOnDemandChunk
                        || !$conversation->last_message_at
                        || ($newestTs && (int) $newestTs >= $conversation->last_message_at->getTimestamp() - 5);
                    // The phone reports unread=0 after ANY send (send=read),
                    // including robot ones — a system send as the newest
                    // outgoing must not silently wipe a real unread badge.
                    if ($chunkIsFresh && $syncUnread !== $storedUnread
                        && !($syncUnread === 0 && $storedUnread > 0 && $this->latestOutgoingIsSystemSend($conversation))) {
                        $convUpdates['unread_count'] = $syncUnread;
                    }
                }
                // A resolved chat whose synced thread carries messages newer
                // than the resolve is live work again — the live webhook
                // already reopens on fresh traffic, and the sync path must
                // mirror it or chats the customer wrote to while the engine
                // was down stay hidden in the completed tab forever. Comparing
                // against resolved_at (not now()) keeps replayed chunks safe:
                // pre-resolve timestamps never reopen a finished chat.
                if (!$preClearHistoryReplay && $conversation->resolved_at && $newestTs
                    && \Carbon\Carbon::createFromTimestamp((int) $newestTs)->gt($conversation->resolved_at)) {
                    $convUpdates['resolved_at'] = null;
                    $convUpdates['resolved_by'] = null;
                    // Re-pool, not reopen-as-mine: the agent who closed it
                    // shouldn't find it back in محادثاتي — it returns to the
                    // shared unassigned pool for whoever picks it up.
                    $convUpdates['assigned_agent_id'] = null;
                    $convUpdates['assigned_at'] = null;
                    $reopened = true;
                }
                // Same one-way rule as is_pinned below: phone "archived"
                // syncs down, but an absent flag can't unarchive a CRM-side
                // archive — the real unarchive signal is the app-state
                // mutation event (chatArchived).
                if (!$preClearHistoryReplay && !empty($conv['archived'])) {
                    $convUpdates['archived_at'] = now();
                }
                // Phone-truth "pinned" floats the chat up — but an absent
                // flag must NOT clear the flag: pin-chat is a CRM-only
                // construct WhatsApp never sees, so every on-demand
                // reconcile chunk (ReconcileSessionUnreadJob) or full resync
                // would otherwise wipe it. A real phone-side UNPIN still
                // arrives as a pinAction app-state mutation via chatPinned.
                if (!$preClearHistoryReplay && !empty($conv['pinned'])) {
                    $convUpdates['is_pinned'] = true;
                    // First time we learn of the pin — anchor its slot in
                    // the pinned block (replayed chunks must not re-stamp).
                    if (empty($conversation->pinned_at)) {
                        $convUpdates['pinned_at'] = now();
                    }
                }
                if ($convUpdates) {
                    $unreadChanged = array_key_exists('unread_count', $convUpdates);
                    $conversation->update($convUpdates);
                    if ($unreadChanged || !empty($reopened)) {
                        // Push the badge change live — a reconcile pull that
                        // clears a stale unread must update open CRM tabs.
                        $this->broadcastConvReadUpdate($conversation);
                    }
                }

                // The owner's uploaded address book wins over pushnames.
                try {
                    \App\Services\CrmContactBook::applyToConversation($conversation);
                } catch (\Throwable $ignored) {}

                // A replayed chunk carries the status the phone saw when it
                // was generated — often older than live receipts already
                // applied. Snapshot stored statuses once per conversation so
                // the import never rewinds read → delivered → sent.
                $statusRank = ['sent' => 1, 'delivered' => 2, 'read' => 3];
                $storedStatuses = tap(
                    WhatsAppMessage::whereIn('message_id', collect($msgs)->pluck('id')->filter()->all()),
                    fn ($q) => $this->scopeToAccount($q, $session)
                )->pluck('status', 'message_id');

                foreach ($msgs as $m) {
                    $fromMe = !empty($m['fromMe']);
                    $type = $m['type'] ?? 'text';
                    if ($type === 'reaction') {
                        continue;
                    }
                    $ts = !empty($m['timestamp'])
                        ? \Carbon\Carbon::createFromTimestamp((int) $m['timestamp'])
                        : now();
                    $sender = $fromMe
                        ? $session->phone_number
                        : preg_replace('/\D/', '', explode('@', $m['participant'] ?? $jid)[0]);

                    $mediaMeta = null;
                    if (!empty($m['media']['mediaKey'])) {
                        $mediaMeta = array_filter([
                            'mediaKey' => $m['media']['mediaKey'] ?? null,
                            'directPath' => $m['media']['directPath'] ?? null,
                            'url' => $m['media']['url'] ?? null,
                            'mimetype' => $m['media']['mimetype'] ?? null,
                            'fileName' => $m['media']['fileName'] ?? null,
                            'type' => $type,
                        ]);
                    }

                    // proto WebMessageInfoStatus: 2=SERVER_ACK, 3=DELIVERY_ACK,
                    // 4=READ, 5=PLAYED — >=4 catches READ+PLAYED; the old >=5
                    // left read messages stuck on gray ✓✓.
                    $importStatus = $fromMe
                        ? (((int) ($m['status'] ?? 2)) >= 4
                            ? WhatsAppMessage::STATUS_READ
                            : (((int) ($m['status'] ?? 2)) >= 3
                                ? WhatsAppMessage::STATUS_DELIVERED
                                : WhatsAppMessage::STATUS_SENT))
                        : WhatsAppMessage::STATUS_DELIVERED;

                    $participantRaw = (string) ($m['participant'] ?? $jid);
                    $histLat = $histLng = null;
                    if ($type === 'location') {
                        $histLat = \App\Services\GeoLocator::coord($m['latitude'] ?? null, -90, 90);
                        $histLng = \App\Services\GeoLocator::coord($m['longitude'] ?? null, -180, 180);
                        if ($histLat === null || $histLng === null) {
                            $parsedLoc = \App\Services\GeoLocator::parseLatLng($m['body'] ?? '');
                            if ($parsedLoc) {
                                [$histLat, $histLng] = $parsedLoc;
                            }
                        }
                    }

                    $values = [
                        'user_id' => $session->user_id,
                        'session_id' => $session->id,
                        'conversation_id' => $conversation->id,
                        'from' => $sender,
                        'to' => $fromMe ? ($m['remoteJid'] ? preg_replace('/\D/', '', explode('@', $m['remoteJid'])[0]) : $phone) : $session->phone_number,
                        'sender_name' => ($isGroup && !$fromMe) ? ($m['pushName'] ?? null) : null,
                        'message' => $m['body'] ?? '',
                        'media_meta' => $mediaMeta,
                        'media_mime_type' => $m['media']['mimetype'] ?? null,
                        'media_caption' => $m['media']['caption'] ?? null,
                        'message_type' => $type,
                        'direction' => $fromMe ? 'outgoing' : 'incoming',
                        // Group senders behind an unresolved @lid carry no
                        // usable digits — skip the guess instead of storing
                        // a wrong country.
                        'sender_country' => $fromMe || str_ends_with($participantRaw, '@lid')
                            ? null
                            : \App\Services\GeoLocator::countryFromPhone(explode('@', $participantRaw)[0]),
                        'latitude' => $histLat,
                        'longitude' => $histLng,
                        'reply_to_id' => $m['quotedMessageId'] ?? null,
                        'is_forwarded' => !empty($m['isForwarded']),
                        'mentioned_jids' => !empty($m['mentionedJids']) ? array_values($m['mentionedJids']) : null,
                        'sent_at' => $ts,
                        'timestamp' => $ts,
                    ];

                    if (CrmConversationPrivacy::messageHiddenByClear($conversation, $ts, null)) {
                        $values['crm_hidden_at'] = $conversation->cleared_at;
                    }

                    // Reply-to-a-status: the quoted stanza id is a status row,
                    // not a chat message — the bubble needs the status card
                    // (thumbnail + "الحالة" + deep-link), not a quote lookup.
                    $sq = $this->statusQuotePayload(
                        $session,
                        $m['quotedMessageId'] ?? null,
                        $m['quotedRemoteJid'] ?? null,
                        $fromMe,
                    );
                    if ($sq) {
                        $values['payload'] = ['status_quote' => $sq];
                    }

                    // Re-synced rows already carry the edited body (the
                    // upsert overwrites `message`) — stamp the flag so the
                    // UI shows the "Edited" badge too.
                    if (!empty($m['edited'])) {
                        $values['edited_at'] = $ts;
                    }

                    // Status only moves forward — a stale chunk must not
                    // downgrade a row that live receipts already advanced.
                    $stored = $storedStatuses[$m['id']] ?? null;
                    if (!$stored || ($statusRank[$stored] ?? 0) <= ($statusRank[$importStatus] ?? 0)) {
                        $values['status'] = $importStatus;
                        $values['delivered_at'] = $importStatus !== WhatsAppMessage::STATUS_SENT ? $ts : null;
                    }

                    $this->upsertMessageForAccount($session, $m['id'], $values);
                    $imported++;
                }
            }

            // The PUSH_NAME chunk often lands after its conversations were
            // imported — apply fresh names to rows still on a "+number"
            // placeholder instead of leaving them numeric until a resync.
            if ($freshPushnames) {
                $this->applyPushnamesToPlaceholders($session, $freshPushnames, $lidToPn);
            }

            $syncType = (int) ($data['syncType'] ?? -1);
            $requestId = $data['requestId'] ?? null;

            // A new sync run resets the cumulative counters. Full-history
            // pulls correlate via requestId; a fresh pairing bootstrap
            // (syncType 0) marks a brand-new run on its own. ON_DEMAND
            // chunks (syncType 6) are single-chat pulls — they must neither
            // reset the run nor drive the global progress to 100%.
            $newRun = $syncType !== 6 && (
                ($requestId && $session->history_sync_request_id !== $requestId)
                || ($syncType === 0 && (int) $session->history_sync_progress >= 100)
            );

            $syncUpdates = [
                'last_activity_at' => now(),
                'history_sync_last_chunk_at' => now(),
                'history_synced_conversations' => DB::raw('history_synced_conversations + ' . $convsSeen),
                'history_synced_messages' => DB::raw('history_synced_messages + ' . $imported),
            ];

            if ($newRun) {
                $syncUpdates['history_synced_conversations'] = $convsSeen;
                $syncUpdates['history_synced_messages'] = $imported;
                $syncUpdates['history_sync_progress'] = 1;
                if ($requestId) {
                    $syncUpdates['history_sync_request_id'] = $requestId;
                }
            }

            if (isset($data['progress']) && $syncType !== 6) {
                $p = max(0, min(100, (int) $data['progress']));
                $baseline = $newRun ? 0 : (int) $session->history_sync_progress;
                $syncUpdates['history_sync_progress'] = max($baseline, $p);
                if ($p >= 100) {
                    $syncUpdates['history_synced_at'] = now();
                }
            } elseif (!$newRun) {
                // Keep the indicator alive while chunks without % stream in.
                $syncUpdates['history_sync_progress'] = max(1, (int) $session->history_sync_progress);
            }
            $session->update($syncUpdates);

            // Reconcile LID-keyed conversations left unmapped by the chunk:
            // a usync lookup per session (throttled) links each PN contact to
            // its LID twin so duplicates collapse into one conversation.
            if (Cache::add("lid_twin_sync_{$session->id}", 1, 60)) {
                app(WhatsAppLidResolver::class)->resolveSessionTwins($session);
            }

            Log::info(
                "WhatsApp history sync session {$session->id}: " .
                count($data['conversations'] ?? []) . " conversations, {$imported} messages, " .
                count($pushnames) . ' pushnames'
            );

            return response()->json(['success' => true, 'imported' => $imported]);
        } catch (\Throwable $e) {
            Log::error('WhatsApp history sync webhook error: ' . $e->getMessage());
            return response()->json(['success' => false, 'error' => $e->getMessage()], 500);
        }
    }

    /**
     * Rename conversations still carrying a "+number" placeholder using
     * freshly arrived pushnames. Real names (address book, saved contact
     * name) are never purely numeric, so only placeholders get touched.
     */
    private function applyPushnamesToPlaceholders(WhatsAppSession $session, array $pushnames, array $lidToPn): void
    {
        // Pushname jids arrive in PN or LID form — resolve LIDs so every
        // name lands on the phone digits the conversation stores.
        $tailToName = [];
        foreach ($pushnames as $jid => $name) {
            $pnJid = str_ends_with($jid, '@lid') ? ($lidToPn[$jid] ?? null) : $jid;
            if (!$pnJid || str_ends_with($pnJid, '@lid')) {
                continue;
            }
            $digits = preg_replace('/\D/', '', explode('@', $pnJid)[0]);
            if (strlen($digits) >= 8) {
                $tailToName[substr($digits, -10)] = $name;
            }
        }
        if (!$tailToName) {
            return;
        }

        $renamed = [];
        WhatsAppConversation::where('session_id', $session->id)
            ->whereNotNull('contact_phone')
            ->where('contact_name', 'REGEXP', '^\\+?[0-9]{5,}$')
            ->chunkById(500, function ($convs) use ($tailToName, &$renamed) {
                foreach ($convs as $conv) {
                    $digits = preg_replace('/\D/', '', (string) $conv->contact_phone);
                    $name = $digits ? ($tailToName[substr($digits, -10)] ?? null) : null;
                    if ($name && $conv->contact_name !== $name) {
                        WhatsAppConversation::where('id', $conv->id)
                            ->update(['contact_name' => $name]);
                        $renamed[] = ['id' => $conv->id, 'contact_name' => $name];
                    }
                }
            });

        foreach (array_chunk($renamed, 200) as $items) {
            try {
                event(new \App\Events\CrmRealtimeEvent($session->user_id, 'conversations.renamed', [
                    'items' => $items,
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (conversations.renamed) failed: ' . $e->getMessage());
            }
        }
    }

    /**
     * The owner's WhatsApp address book, decoded by the engine from app-state
     * sync — the names the user actually saved on their phone. Rows are
     * upserted into the CRM contact book (which already wins over pushnames)
     * and matching conversations are renamed.
     */
    public function contactsSync(Request $request)
    {
        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'contacts' => 'required|array|max:2000',
                'contacts.*.jid' => 'required|string|max:80',
                'contacts.*.name' => 'required|string|max:190',
                'contacts.*.firstName' => 'nullable|string|max:190',
            ]);

            $session = $this->resolveSession($data['userId']);
            if (!$session) {
                Log::warning("WhatsApp contacts sync: no session for {$data['userId']}");
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            $ownerId = $session->user_id;

            // LID-keyed contacts map to a phone number through the lid→pn
            // table filled by history-sync and live traffic.
            $lidJids = collect($data['contacts'])
                ->pluck('jid')
                ->filter(fn ($j) => is_string($j) && str_ends_with($j, '@lid'))
                ->values();
            $lidToPn = $lidJids->isNotEmpty()
                ? DB::table('whatsapp_lid_mappings')->whereIn('lid', $lidJids)->pluck('pn', 'lid')
                : collect();

            $upserts = [];
            foreach ($data['contacts'] as $c) {
                $name = trim((string) ($c['name'] ?? ''));
                if ($name === '' || mb_strlen($name) > 190) {
                    continue;
                }
                $jid = $c['jid'];
                if (str_ends_with($jid, '@lid')) {
                    $jid = $lidToPn[$jid] ?? null;
                    if (!$jid) {
                        continue; // can't map this contact to a phone number yet
                    }
                }
                $phone = \App\Services\CrmContactBook::normalizePhone(explode('@', $jid)[0]);
                if (!$phone) {
                    continue;
                }
                $tail = \App\Services\CrmContactBook::tail($phone);
                $upserts[$tail] = [
                    'owner_id' => $ownerId,
                    'name' => $name,
                    'phone' => $phone,
                    'phone_tail' => $tail,
                    'created_at' => now(),
                    'updated_at' => now(),
                ];
            }

            foreach (array_chunk(array_values($upserts), 500) as $chunk) {
                \App\Models\CrmContact::upsert(
                    $chunk,
                    ['owner_id', 'phone_tail'],
                    ['name', 'phone', 'updated_at']
                );
            }

            // Rename matching conversations — the book name wins. Only rows
            // whose current name differs get touched (a resync replays the
            // whole address book on every reconnect).
            $renamed = 0;
            $tailToName = collect($upserts)->mapWithKeys(fn ($r) => [$r['phone_tail'] => $r['name']]);
            if ($tailToName->isNotEmpty()) {
                $sessionIds = WhatsAppSession::where('user_id', $ownerId)->pluck('id');
                if ($sessionIds->isNotEmpty()) {
                    WhatsAppConversation::whereIn('session_id', $sessionIds)
                        ->whereNotNull('contact_phone')
                        ->chunkById(500, function ($convs) use ($tailToName, &$renamed) {
                            foreach ($convs as $conv) {
                                $digits = preg_replace('/\D/', '', (string) $conv->contact_phone);
                                $name = $digits ? ($tailToName[substr($digits, -10)] ?? null) : null;
                                if ($name && $conv->contact_name !== $name) {
                                    WhatsAppConversation::where('id', $conv->id)
                                        ->update(['contact_name' => $name]);
                                    $renamed++;
                                }
                            }
                        });
                }
            }

            try {
                event(new \App\Events\CrmRealtimeEvent($ownerId, 'contacts.synced', [
                    'contacts' => count($upserts),
                    'renamed' => $renamed,
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (contacts.synced) failed: ' . $e->getMessage());
            }

            Log::info(
                "WhatsApp contacts sync session {$session->id}: " .
                count($upserts) . " contacts, {$renamed} conversations renamed"
            );

            return response()->json([
                'success' => true,
                'contacts' => count($upserts),
                'renamed' => $renamed,
            ]);
        } catch (\Throwable $e) {
            Log::error('WhatsApp contacts sync webhook error: ' . $e->getMessage());
            return response()->json(['success' => false, 'error' => $e->getMessage()], 500);
        }
    }

    /**
     * Handle incoming message from WhatsApp service.
     */
    public function messageReceived(Request $request)
    {
        // A pin/unpin action rides in data.pin — flag the conversation and
        // skip the bubble entirely.
        $pinInfo = $request->input('pin');
        if (is_array($pinInfo) && !empty($pinInfo['action'])) {
            $pJid = (string) ($request->input('from') ?? '');
            if ($pJid) {
                $session = !empty($request->input('userId')) ? $this->resolveSession((string) $request->input('userId')) : null;
                $convQ = WhatsAppConversation::query()
                    ->when($session, fn ($q, $s) => $q->where('session_id', $s->id))
                    ->where('contact_jid', $pJid);
                $pConv = $convQ->first();
                if ($pConv) {
                    if (($pinInfo['action'] ?? '') === 'unpin') {
                        $pConv->update(['pinned_message_id' => null, 'pin_expires_at' => null]);
                    } else {
                        $pMsg = !empty($pinInfo['messageId'])
                            ? WhatsAppMessage::where('conversation_id', $pConv->id)->where('message_id', $pinInfo['messageId'])->first()
                            : null;
                        if ($pMsg) {
                            $pConv->update(['pinned_message_id' => $pMsg->id, 'pin_expires_at' => now()->addDays(7)]);
                        }
                    }
                }
            }
            return response()->json(['success' => true, 'pin' => true]);
        }

        try {
            $data = $request->validate([
                'userId' => 'required|string',
                'from' => 'required|string',
                'senderPhone' => 'nullable|string',
                'senderLid' => 'nullable|string',
                'senderName' => 'nullable|string',
                'fromMe' => 'nullable|boolean',
                'body' => 'nullable|string',
                'type' => 'nullable|string',
                'mediaUrl' => 'nullable|string',
                'mediaMeta' => 'nullable|array',
                'mimeType' => 'nullable|string',
                'messageId' => 'nullable|string',
                'isGroup' => 'nullable|boolean',
                'replyToId' => 'nullable|string',
                // contextInfo.remoteJid — 'status@broadcast' marks a reply
                // to a status (engine forwards it as quotedRemoteJid).
                'replyToRemoteJid' => 'nullable|string',
                'adContext' => 'nullable|array',
                'isForwarded' => 'nullable|boolean',
                'pin' => 'nullable|array',
                'mentionedJids' => 'nullable|array',
                'edited' => 'nullable|boolean',
                'editTargetId' => 'nullable|string',
                'viewOnce' => 'nullable|boolean',
                'poll' => 'nullable|array',
                'event' => 'nullable|array',
                'invite' => 'nullable|array',
                'button' => 'nullable|array',
                'latitude' => 'nullable|numeric',
                'longitude' => 'nullable|numeric',
                'msgTimestamp' => 'nullable|integer',
                'timestamp' => 'nullable',
            ]);

            $session = $this->resolveSession($data['userId']);

            if (!$session) {
                Log::warning("WhatsApp message received: no session for {$data['userId']}");
                return response()->json(['success' => false, 'message' => 'Session not found'], 404);
            }

            $session->update(['last_activity_at' => now()]);

            // Status updates arrive addressed to status@broadcast — they are
            // stories, not chat messages. Store them in whatsapp_statuses and
            // never let them create a conversation/bubble.
            if (str_ends_with($data['from'], '@broadcast')) {
                $this->recordStatus($session, $data);
                return response()->json(['success' => true, 'status' => true]);
            }

            // Engine resolved a LID chat to its PN jid — persist the mapping
            // so history chunks and future traffic resolve the same way, and
            // merge the LID-keyed conversation into this one if it exists.
            $lidResolver = app(WhatsAppLidResolver::class);
            $senderLidJid = null;
            if (
                !empty($data['senderLid'])
                && str_ends_with($data['senderLid'], '@lid')
                && str_ends_with($data['from'], '@s.whatsapp.net')
            ) {
                $senderLidJid = $data['senderLid'];
                // upsert (INSERT … ON DUPLICATE KEY UPDATE) — a parallel
                // webhook for the same contact otherwise races the
                // update-then-insert pair into a 1062 that kills the whole
                // message.
                DB::table('whatsapp_lid_mappings')->upsert(
                    ['lid' => $senderLidJid, 'pn' => $data['from'], 'updated_at' => now(), 'created_at' => now()],
                    ['lid'],
                    ['pn', 'updated_at']
                );
            }

            // Canonicalize a LID sender to its known phone-number JID so the
            // message lands in the contact's single conversation.
            $fromJid = $data['from'];
            if (str_ends_with($fromJid, '@lid')) {
                $knownPn = DB::table('whatsapp_lid_mappings')->where('lid', $fromJid)->value('pn');
                if ($knownPn && str_ends_with($knownPn, '@s.whatsapp.net')) {
                    $fromJid = $knownPn;
                    $senderLidJid = $senderLidJid ?? $data['from'];
                }
            }

            // Group senders increasingly arrive as @lid — the engine then
            // sends senderPhone='' + senderLid. Falling back to `from` (the
            // GROUP JID) stored the group id as the sender and wiped sender
            // identity entirely, so prefer the LID digits here.
            $senderPhone = !empty($data['senderPhone'])
                ? $data['senderPhone']
                : (!empty($data['senderLid'])
                    ? preg_replace('/\D/', '', explode('@', (string) $data['senderLid'])[0])
                    : (str_ends_with($fromJid, '@lid')
                        ? null
                        : preg_replace('/@.*$/', '', $fromJid)));
            $fromMe = (bool) ($data['fromMe'] ?? false);
            // WA identifies our own group posts by our own LID, not the phone
            // number — the engine can't match it, so they arrive fromMe=false
            // and render as incoming group messages. Resolve the sender
            // identity through the LID map; when it lands on the session's
            // own number it's our message synced from the phone.
            if (!$fromMe) {
                $ownPn = preg_replace('/\D/', '', (string) $session->phone_number);
                foreach (array_filter([$data['senderPhone'] ?? null, $data['senderLid'] ?? null]) as $sid) {
                    $sidDigits = preg_replace('/\D/', '', (string) $sid);
                    if (!$sidDigits) continue;
                    if ($sidDigits === $ownPn) { $fromMe = true; break; }
                    if (str_ends_with((string) $sid, '@lid')) {
                        $pn = DB::table('whatsapp_lid_mappings')->where('lid', $sid)->value('pn');
                        if ($pn && preg_replace('/\D/', '', $pn) === $ownPn) { $fromMe = true; break; }
                    }
                }
            }
            // The stanza's notify attr carries the author's pushname — on
            // fromMe messages (owner replying from the WhatsApp app) that is
            // OUR name and must never become the customer's contact_name.
            $senderName = $fromMe ? null : ($data['senderName'] ?? null);
            $body = $data['body'] ?? '';
            $messageType = $data['type'] ?? 'text';
            $messageId = $data['messageId'] ?? null;
            $isGroup = (bool) ($data['isGroup'] ?? false);

            // Live pushnames feed the same table history-sync uses — the next
            // chunk or fresh conversation resolves the name instead of first
            // rendering a bare "+number".
            if (!$fromMe && !$isGroup && $senderName) {
                // Atomic upsert — two webhook hits for the same new contact
                // used to race updateOrInsert into a 1062 and drop the
                // message entirely.
                DB::table('whatsapp_pushnames')->upsert(
                    ['jid' => $fromJid, 'pushname' => mb_substr($senderName, 0, 190), 'updated_at' => now(), 'created_at' => now()],
                    ['jid'],
                    ['pushname', 'updated_at']
                );
            }
            $contactPhone = $fromMe
                ? preg_replace('/\D/', '', explode('@', $fromJid)[0])
                : ($senderPhone ?: preg_replace('/\D/', '', explode('@', $fromJid)[0]));
            $rawTs = !empty($data['msgTimestamp']) ? (int) $data['msgTimestamp'] : 0;
            if ($rawTs > 100000000000) {
                $rawTs = intdiv($rawTs, 1000);
            }
            $msgTime = $rawTs > 0
                ? \Carbon\Carbon::createFromTimestamp($rawTs)
                : now();

            // Resolve or create the conversation for this contact. JID match
            // first, then fall back to the phone number so a chat already
            // stored under another JID form (@lid ↔ @s.whatsapp.net) is
            // continued instead of forked into a twin.
            $conversation = WhatsAppConversation::where('session_id', $session->id)
                ->where('contact_jid', $fromJid)
                ->first();
            if (!$conversation && $contactPhone) {
                $conversation = WhatsAppConversation::where('session_id', $session->id)
                    ->where('contact_phone', $contactPhone)
                    ->first();
            }
            // Same-number orphan left behind by a deleted session — adopt it
            // (or fold it into the live twin) so resolved chats can resurface
            // and history stays in one thread instead of a fresh empty row.
            $conversation = $this->adoptOrphanedConversation($session, $fromJid, $contactPhone, $conversation);
            if (!$conversation) {
                try {
                    $conversation = WhatsAppConversation::create([
                        'session_id' => $session->id,
                        'contact_jid' => $fromJid,
                        'user_id' => $session->user_id,
                        'contact_phone' => $contactPhone,
                        'contact_name' => $senderName ?: '+' . $contactPhone,
                        'last_message_at' => $msgTime,
                    ]);
                } catch (\Illuminate\Database\QueryException $e) {
                    // A parallel webhook hit for the same contact won the
                    // insert race — adopt the row it created instead of
                    // letting the 1062 kill this message.
                    $conversation = WhatsAppConversation::where('session_id', $session->id)
                        ->where('contact_jid', $fromJid)
                        ->first()
                        ?? WhatsAppConversation::where('session_id', $session->id)
                            ->where('contact_phone', $contactPhone)
                            ->first();
                    if (!$conversation) {
                        throw $e;
                    }
                }
            }

            // Merge PN/LID twin conversations for the same resolved contact
            if ($senderLidJid) {
                $lidResolver->mergeLidConversation($session, $senderLidJid, $conversation);
            }
            $lidResolver->mergeTwinsFor($session, $conversation->fresh() ?? $conversation);
            $conversation = $conversation->fresh() ?? $conversation;

            $existingMessage = null;
            if ($messageId && $conversation->cleared_at) {
                $existingQuery = WhatsAppMessage::where('user_id', $session->user_id)
                    ->where('message_id', $messageId);
                $this->scopeToAccount($existingQuery, $session);
                $existingMessage = $existingQuery->first();
            }
            $isNewCustomerMessageInClearSecond = false;
            if (!$fromMe && !$existingMessage && $conversation->cleared_at && $conversation->cleared_before) {
                $clearedAt = \Carbon\Carbon::parse($conversation->cleared_at);
                $clearSecond = $clearedAt->copy()->startOfSecond();
                $isNewCustomerMessageInClearSecond = $msgTime->gte($clearSecond)
                    && $msgTime->lt($conversation->cleared_before)
                    && now()->gte($clearedAt)
                    && now()->lte($clearedAt->copy()->addSeconds(5));
            }
            $isClearedHistoryReplay = !$isNewCustomerMessageInClearSecond
                && !($existingMessage && !$existingMessage->crm_hidden_at)
                && CrmConversationPrivacy::messageHiddenByClear($conversation, $msgTime, null);

            $convUpdate = [
                'last_message_at' => $msgTime->gt($conversation->last_message_at ?? now()->subSecond())
                    ? $msgTime
                    : ($conversation->last_message_at ?? $msgTime),
                'last_message' => $body ?: ($messageType !== 'text' ? "[{$messageType}]" : ''),
                'last_message_type' => $messageType,
                'last_message_direction' => $fromMe ? 'outgoing' : 'incoming',
                // A fromMe message was only SENT so far — stamping it
                // 'delivered' shows a phantom ✓✓ until the real receipt
                // lands (and forever if it never does).
                'last_message_status' => $fromMe
                    ? WhatsAppMessage::STATUS_SENT
                    : WhatsAppMessage::STATUS_DELIVERED,
            ];
            if ($isNewCustomerMessageInClearSecond) {
                $convUpdate['last_message_at'] = $conversation->cleared_before;
            }
            if (!$fromMe) {
                $convUpdate['unread_count'] = ($conversation->unread_count ?? 0) + 1;
                // A resolved chat that gets a fresh customer reply reopens —
                // the rating stays, the "مكتمل" badge and stale lock clear.
                if ($conversation->resolved_at) {
                    $convUpdate['resolved_at'] = null;
                    $convUpdate['resolved_by'] = null;
                    // Re-pool, not reopen-as-mine — see historySync.
                    $convUpdate['assigned_agent_id'] = null;
                    $convUpdate['assigned_at'] = null;
                }
            } else {
                // Reply sent straight from the WhatsApp app — the owner has
                // clearly seen this chat, so a stale unread badge is wrong.
                // SYSTEM sends (auto-reply, scheduled) are NOT a human view:
                // their echo must not wipe the customer's unread badge —
                // that's exactly what hid overnight auto-replied chats.
                // The row upsert below hasn't run yet — resolve the echo by
                // stanza id (system sends were stored at dispatch time).
                if (($conversation->unread_count ?? 0) > 0 && $messageId) {
                    $echoRow = tap(
                        WhatsAppMessage::where('message_id', $messageId),
                        fn ($q) => $this->scopeToAccount($q, $session)
                    )->first(['id', 'sent_by_user_id']);
                    if (!$echoRow || !$this->outgoingIsSystemSend($echoRow)) {
                        $convUpdate['unread_count'] = 0;
                    }
                }
                // A reply from the phone (or another linked device) means the
                // thread is live again — reopen a completed chat exactly like
                // a fresh customer reply does. Only phone-side sends qualify:
                // a message_id we already stored came from a CRM/engine send,
                // and letting that reopen would empty the completed tab on
                // every campaign echo.
                if ($conversation->resolved_at
                    && $messageId
                    && !tap(
                        WhatsAppMessage::where('message_id', $messageId),
                        fn ($q) => $this->scopeToAccount($q, $session)
                    )->exists()) {
                    $convUpdate['resolved_at'] = null;
                    $convUpdate['resolved_by'] = null;
                    // Re-pool, not reopen-as-mine — see historySync.
                    $convUpdate['assigned_agent_id'] = null;
                    $convUpdate['assigned_at'] = null;
                }
                // Human takeover — only an EXPLICIT stop command pauses the
                // bot («يوقف / stop / سيبه / 🛑»). Ordinary phone replies
                // stay live alongside the bot; «اشتغل / resume» brings it
                // back early. Engine/CRM sends reach the same gate through
                // message-sent instead.
                if ($messageId
                    && !tap(
                        WhatsAppMessage::where('message_id', $messageId),
                        fn ($q) => $this->scopeToAccount($q, $session)
                    )->exists()) {
                    if (\App\Services\SellerBot\SellerBotService::isBotResumeText($body)) {
                        $conversation->update(['ai_disabled_until' => null]);
                        $this->setSellerBotPausedBy($session, $conversation, null);
                    } elseif (\App\Services\SellerBot\SellerBotService::isBotStopText($body)) {
                        $this->pauseSellerBotForHumanReply($session, $conversation);
                    }
                }
            }
            if ($senderName && (!$conversation->contact_name || str_starts_with($conversation->contact_name, '+'))) {
                $convUpdate['contact_name'] = $senderName;
            }
            if ($contactPhone && !$conversation->contact_phone) {
                $convUpdate['contact_phone'] = $contactPhone;
            }
            // The contact's country is free signal — it falls straight out
            // of the international phone prefix, no query needed.
            if (empty($conversation->contact_country)) {
                $contactCountry = \App\Services\GeoLocator::countryFromPhone($contactPhone);
                if ($contactCountry) {
                    $convUpdate['contact_country'] = $contactCountry;
                }
            }
            if ($isClearedHistoryReplay) {
                // A delayed retry of pre-delete traffic must never repaint the
                // cleared preview, revive unread badges, or reopen workflow state.
                foreach ([
                    'last_message_at', 'last_message', 'last_message_type',
                    'last_message_direction', 'last_message_status', 'unread_count',
                    'resolved_at', 'resolved_by', 'assigned_agent_id', 'assigned_at',
                ] as $clearedReplayKey) {
                    unset($convUpdate[$clearedReplayKey]);
                }
            }
            if ($convUpdate) {
                $conversation->update($convUpdate);
            }

            // Business accounts publish an address + map pin in their
            // profile — the only exact sender location WhatsApp exposes
            // without the customer sharing it. One queued w:biz query per
            // contact (bounded retries), never on the request path.
            if (
                !$fromMe && !$isGroup
                && (int) ($conversation->business_profile_attempts ?? 0) < 5
            ) {
                $conversation->increment('business_profile_attempts');
                \App\Jobs\FetchBusinessProfileJob::dispatch($conversation->id);
            }

            // The customer's reply just landed — a lingering "typing…" flag
            // would keep glowing under a message that already arrived.
            if (!$fromMe) {
                $tKey = "crm_typing:owner:{$session->user_id}";
                $tMap = Cache::get($tKey) ?: [];
                if (isset($tMap[$conversation->id])) {
                    unset($tMap[$conversation->id]);
                    $tMap ? Cache::put($tKey, $tMap, now()->addMinutes(5)) : Cache::forget($tKey);
                }

                // WhatsApp only pushes a contact's typing chatstate to
                // devices subscribed to their presence. A sender who just
                // messaged is likely to type next — subscribe (debounced)
                // so "يكتب الآن…" reaches the chat and the chat list.
                $this->subscribePresence($session, $fromJid);
            }

            // The owner's uploaded address book wins over pushnames.
            try {
                \App\Services\CrmContactBook::applyToConversation($conversation);
            } catch (\Throwable $ignored) {}

            // Geo inference must run on real phone digits only — a LID's
            // numeric id is NOT a phone number and would pin a false
            // country on the row. For LID senders we take the explicit
            // senderPhone the engine resolved, else nothing.
            $geoPhone = null;
            if (!$fromMe) {
                if ($isGroup) {
                    $geoPhone = !empty($data['senderPhone']) ? $data['senderPhone'] : null;
                } else {
                    $geoPhone = str_ends_with($fromJid, '@lid')
                        ? (!empty($data['senderPhone']) ? $data['senderPhone'] : null)
                        : $contactPhone;
                }
            }

            // Shared-location pins arrive either as explicit lat/lng fields
            // (fresh engine payloads) or embedded in the body as "lat,lng"
            // when no place name was attached.
            $geoLat = $geoLng = null;
            if ($messageType === 'location') {
                $geoLat = \App\Services\GeoLocator::coord($data['latitude'] ?? null, -90, 90);
                $geoLng = \App\Services\GeoLocator::coord($data['longitude'] ?? null, -180, 180);
                if ($geoLat === null || $geoLng === null) {
                    $parsed = \App\Services\GeoLocator::parseLatLng($body);
                    if ($parsed) {
                        [$geoLat, $geoLng] = $parsed;
                    }
                }
            }

            // Save incoming message record if it has a messageId or body
            $incomingMessage = null;
            if ($messageId || !empty($data['mediaUrl'])) {
                $msgValues = [
                    'user_id' => $session->user_id,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'from' => $fromMe ? $session->phone_number : $senderPhone,
                    'to' => $fromMe ? ($conversation->contact_jid ?: $fromJid) : $session->phone_number,
                    // Group sender's pushname — the bubble label prefers the
                    // owner's saved contact name, resolved at read time.
                    'sender_name' => ($isGroup && !$fromMe) ? $senderName : null,
                    'message' => $body,
                    'media_mime_type' => $data['mimeType'] ?? null,
                    'message_type' => $messageType,
                    'direction' => $fromMe ? 'outgoing' : 'incoming',
                    'origin' => $fromMe ? WhatsAppMessage::ORIGIN_PHONE_ECHO : WhatsAppMessage::ORIGIN_INCOMING,
                    // fromMe = sent from the phone app. It reached the server
                    // (single ✓) but not necessarily the device — 'delivered'
                    // here was the phantom ✓✓; real receipts advance it.
                    'status' => $fromMe
                        ? WhatsAppMessage::STATUS_SENT
                        : WhatsAppMessage::STATUS_DELIVERED,
                    'reply_to_id' => $data['replyToId'] ?? null,
                    'is_forwarded' => !empty($data['isForwarded']),
                    'mentioned_jids' => !empty($data['mentionedJids']) ? array_values($data['mentionedJids']) : null,
                    'sender_country' => $fromMe ? null : \App\Services\GeoLocator::countryFromPhone($geoPhone),
                    'is_view_once' => !empty($data['viewOnce']),
                    'sent_at' => $msgTime,
                    'delivered_at' => $fromMe ? null : $msgTime,
                    'timestamp' => $msgTime,
                ];
                if ($isClearedHistoryReplay) {
                    $msgValues['crm_hidden_at'] = $conversation->cleared_at;
                }
                // Rich structured content (poll options, event details,
                // group-invite data) rides in the payload column so the
                // bubble can render a real card instead of an empty row.
                $payloadExtra = array_filter([
                    'poll' => $data['poll'] ?? null,
                    'event' => $data['event'] ?? null,
                    'invite' => $data['invite'] ?? null,
                    'button' => $data['button'] ?? null,
                    // Click-to-WhatsApp ad context — the bot reads this to
                    // know exactly which product the customer tapped in on.
                    'ad' => $data['adContext'] ?? null,
                    // Reply-to-a-status (someone answered OUR story, or a
                    // phone echo of our reply): bubble renders the status
                    // card + deep-link instead of a missing quote.
                    'status_quote' => $this->statusQuotePayload(
                        $session,
                        $data['replyToId'] ?? null,
                        $data['replyToRemoteJid'] ?? null,
                        $fromMe,
                    ),
                ], fn ($v) => $v !== null);
                if ($payloadExtra) {
                    $msgValues['payload'] = $payloadExtra;
                }
                if (!empty($data['mediaUrl'])) {
                    $msgValues['media_url'] = $data['mediaUrl'];
                }
                if (!empty($data['mediaMeta']) && is_array($data['mediaMeta'])) {
                    $msgValues['media_meta'] = $data['mediaMeta'];
                }
                if ($geoLat !== null && $geoLng !== null) {
                    $msgValues['latitude'] = $geoLat;
                    $msgValues['longitude'] = $geoLng;
                }
                // A re-delivered webhook must not rewind a row that delivery/
                // read receipts already advanced.
                if ($messageId && tap(
                        WhatsAppMessage::where('message_id', $messageId)
                            ->whereIn('status', [WhatsAppMessage::STATUS_DELIVERED, WhatsAppMessage::STATUS_READ]),
                        fn ($q) => $this->scopeToAccount($q, $session)
                    )->exists()) {
                    unset($msgValues['status'], $msgValues['delivered_at']);
                }
                // WhatsApp "edited message" — the wire stanza carries a NEW
                // message id while its inner key points at the original row.
                // Update that row's text in place (never a duplicate bubble);
                // fall back to a normal insert only when the original is
                // unknown (pre-sync chat, row purged).
                $editTarget = !empty($data['edited']) && !empty($data['editTargetId'])
                    ? tap(
                        WhatsAppMessage::where('message_id', $data['editTargetId']),
                        fn ($q) => $this->scopeToAccount($q, $session)
                    )->first()
                    : null;
                if ($editTarget) {
                    $editValues = [
                        'message' => $body,
                        'edited_at' => $msgTime,
                    ];
                    if (!empty($msgValues['media_url'])) $editValues['media_url'] = $msgValues['media_url'];
                    if (!empty($msgValues['media_mime_type'])) $editValues['media_mime_type'] = $msgValues['media_mime_type'];
                    if (!empty($msgValues['media_meta'])) $editValues['media_meta'] = $msgValues['media_meta'];
                    if (!empty($msgValues['payload'])) $editValues['payload'] = $msgValues['payload'];
                    $editTarget->update($editValues);
                    $incomingMessage = $editTarget->fresh();
                } else {
                    if (!empty($data['edited'])) {
                        $msgValues['edited_at'] = $msgTime;
                    }
                    $incomingMessage = $this->upsertMessageForAccount(
                        $session,
                        $messageId ?: ('inc_' . uniqid()),
                        $msgValues
                    );
                }
            }

            if ($isClearedHistoryReplay) {
                return response()->json(['success' => true, 'hidden_history_replay' => true]);
            }

            // Push to the CRM realtime channel so every open agent browser
            // sees the new message instantly — no polling wait.
            $broadcastMessage = $incomingMessage?->toArray();
            if ($broadcastMessage && $isGroup && !$fromMe) {
                // Same sender resolution as getMessages: saved contact book
                // name wins over the stored pushname; LID digits resolve
                // through the lid→pn map so a number never shows as-is.
                $fromDigits = preg_replace('/\D/', '', (string) ($broadcastMessage['from'] ?? ''));
                $pn = strlen($fromDigits) >= 15
                    ? DB::table('whatsapp_lid_mappings')->where('lid', $fromDigits . '@lid')->value('pn')
                    : null;
                $resolvedPhone = $pn ? preg_replace('/\D/', '', (string) $pn) : $fromDigits;
                $bookName = $resolvedPhone
                    ? \App\Services\CrmContactBook::nameFor((int) $session->user_id, $resolvedPhone)
                    : null;
                $broadcastMessage['sender_phone'] = $resolvedPhone ?: null;
                if ($bookName) {
                    $broadcastMessage['sender_name'] = $bookName;
                }
            }
            try {
                $freshConv = $conversation->fresh([
                    'assignedAgent:id,name',
                    'resolvedBy:id,name',
                    'lastOutgoingUser:id,name',
                    'transferredBy:id,name',
                ]);
                event(new \App\Events\CrmRealtimeEvent($session->user_id, 'message.new', [
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'conversation' => $freshConv ? array_merge(
                        $freshConv->only([
                            'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                            'contact_avatar', 'last_message', 'last_message_at',
                            'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                            'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                            'rating', 'rating_note', 'last_outgoing_user_id',
                            'transferred_by', 'transferred_at', 'transfer_count',
                            'cleared_at', 'cleared_before',
                        ]),
                        [
                            'assigned_agent' => $freshConv->assignedAgent ? [
                                'id' => $freshConv->assignedAgent->id,
                                'name' => $freshConv->assignedAgent->name,
                            ] : null,
                            'resolved_by_agent' => $freshConv->resolvedBy ? [
                                'id' => $freshConv->resolvedBy->id,
                                'name' => $freshConv->resolvedBy->name,
                            ] : null,
                            'last_outgoing_user' => $freshConv->lastOutgoingUser ? [
                                'id' => $freshConv->lastOutgoingUser->id,
                                'name' => $freshConv->lastOutgoingUser->name,
                            ] : null,
                            'transferred_by_agent' => $freshConv->transferredBy ? [
                                'id' => $freshConv->transferredBy->id,
                                'name' => $freshConv->transferredBy->name,
                            ] : null,
                        ]
                    ) : null,
                    'message' => $broadcastMessage,
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (message.new) failed: ' . $e->getMessage());
            }

            // Real push to the mobile app — owner + assigned agent devices
            // get the custom ding notification for genuinely incoming msgs.
            // wasRecentlyCreated skips re-delivered webhooks (engine retries,
            // history replays) that updateOrCreate matched — no double dings.
            // Archived chats are deliberately hidden — pinging anyone about a
            // conversation nobody can see is exactly the ghost-notification
            // confusion reported ("إشعار بيوصل لجروب مش عندي").
            if (!$fromMe && $incomingMessage && $incomingMessage->wasRecentlyCreated) {
                try {
                    $convFresh = $conversation->fresh();
                    if (!$convFresh->archived_at) {
                        $title = $convFresh->contact_name
                            ?: ($convFresh->contact_phone ? '+' . $convFresh->contact_phone : 'عميل');
                        $body = $incomingMessage->message
                            ?: match ($incomingMessage->message_type) {
                                'image' => '📷 صورة',
                                'video' => '🎥 فيديو',
                                'audio', 'voice' => '🎵 تسجيل صوتي',
                                'document' => '📄 ملف',
                                default => 'رسالة جديدة',
                            };
                        // Owner always gets pinged. Assigned chat → its agent.
                        // Unassigned (still in the pool) → every agent whose
                        // session visibility covers this session, or nobody
                        // would know a new customer arrived.
                        $targets = collect([$session->user_id]);
                        if ($convFresh->assigned_agent_id) {
                            $targets->push($convFresh->assigned_agent_id);
                        } else {
                            $sessionId = $session->id;
                            $agents = \App\Models\User::where('crm_parent_id', $session->user_id)
                                ->where('crm_role', 'agent')
                                ->get(['id', 'crm_assigned_sessions', 'crm_group_id']);
                            $groupSessions = \App\Models\CrmGroup::where('owner_id', $session->user_id)
                                ->pluck('session_ids', 'id');
                            foreach ($agents as $agent) {
                                $gs = $agent->crm_group_id ? ($groupSessions[$agent->crm_group_id] ?? null) : null;
                                $visible = is_array($gs) && count($gs) > 0 ? $gs
                                    : (is_array($agent->crm_assigned_sessions) && count($agent->crm_assigned_sessions) > 0
                                        ? $agent->crm_assigned_sessions : null);
                                // null = "all sessions" — agent with no restriction
                                // sees the whole pool.
                                if ($visible === null || in_array($sessionId, array_map('intval', $visible), true)) {
                                    $targets->push($agent->id);
                                }
                            }
                        }
                        $targets = $targets->filter()->unique()->values();
                        // Do NOT drop muted users here: notifyIncoming first
                        // sends the invisible msg.sync payload (muted chats
                        // still download like WhatsApp), then applies the mute
                        // gate only to the visible/audible notification.
                        $isGroupChat = str_ends_with((string) $conversation->contact_jid, '@g.us');
                        $senderName = $isGroupChat ? trim((string) ($incomingMessage->sender_name ?? '')) : '';
                        $messageTsMs = (($incomingMessage->timestamp ?? null) ? $incomingMessage->timestamp->getTimestamp() : now()->getTimestamp()) * 1000;
                        // WhatsApp-style group lines carry the sender inline —
                        // «أحمد: الرسالة» — otherwise a bundled group burst is
                        // unreadable. The buffer in notifyIncoming accumulates
                        // these verbatim, so every line keeps its own sender.
                        if ($isGroupChat && $senderName !== '') {
                            $body = $senderName . ': ' . $body;
                        }
                        foreach ($targets as $uid) {
                            \App\Services\ExpoPushService::notifyIncoming(
                                $uid, $title, $body,
                                [
                                    'conversation_id' => $conversation->id,
                                    'conversation_title' => $title,
                                    'chat_jid' => $conversation->contact_jid,
                                    'message_row_id' => $incomingMessage->id,
                                    'sender_name' => $senderName,
                                    'sender_jid' => (string) ($incomingMessage->from ?? ''),
                                    'session_id' => (string) $session->id,
                                    'message_ts' => (string) $messageTsMs,
                                    'is_group' => $isGroupChat ? '1' : '',
                                    'avatar' => '/api/crm/avatar/' . $conversation->id,
                                ]
                            );
                        }
                    }
                } catch (\Throwable $e) {
                    Log::warning('ExpoPush (message.new) failed: ' . $e->getMessage());
                }
            }

            // Dispatch incoming message event for user webhooks
            WebhookDispatcher::dispatch($session->user_id, 'message.received', [
                'session_id' => $session->id,
                'from' => $fromMe ? $session->phone_number : $senderPhone,
                'to' => $fromMe ? $contactPhone : $session->phone_number,
                'message' => $body,
                'message_type' => $messageType,
                'message_id' => $messageId,
                'timestamp' => now()->toIso8601String(),
                'direction' => $fromMe ? 'outgoing' : 'incoming',
            ]);

            // Auto Reply handling:
            // 1. Ignore own messages, group chats, broadcast channels, newsletters, or empty sender
            if ($fromMe || $isGroup || str_contains($data['from'], '@g.us') || str_contains($data['from'], 'broadcast') || str_contains($data['from'], 'newsletter') || empty($senderPhone)) {
                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'group_or_broadcast']);
            }

            // «البياع» — the Trendat sales bot owns the session's replies
            // when enabled; the generic auto-reply stays silent for it.
            $sellerBotEnabled = \App\Models\SellerBotSetting::where('session_id', $session->id)
                ->where('is_enabled', true)
                ->exists();
            if ($sellerBotEnabled) {
                if ($incomingMessage) {
                    // Debounce: the job waits a few seconds then merges every
                    // fragment of the burst into ONE seller turn — a customer
                    // firing 4 rapid messages gets one coherent reply, not 4.
                    // 4s balances batching vs snappy replies; stragglers land
                    // in the next turn via the per-conv lock + release cycle.
                    \App\Jobs\ProcessSellerBotMessageJob::dispatch(
                        $incomingMessage->id,
                        is_array($data['button'] ?? null) ? $data['button'] : null,
                    )->delay(now()->addSeconds(4));
                }
                return response()->json(['success' => true, 'auto_replied' => false, 'seller_bot' => true]);
            }

            // 2. Check if auto reply is enabled for this session
            $autoReply = WhatsAppAutoReply::where('user_id', $session->user_id)
                ->where('session_id', $session->id)
                ->where('is_enabled', true)
                ->first();

            if (!$autoReply) {
                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'disabled']);
            }

            // Static mode requires a non-empty static reply text
            if ($autoReply->mode === 'static' && empty(trim($autoReply->reply_message))) {
                WhatsAppAutoReplyLog::create([
                    'user_id' => $session->user_id,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'incoming_message_id' => $incomingMessage?->id,
                    'sender_phone' => $senderPhone,
                    'sender_name' => $senderName,
                    'incoming_message' => $body,
                    'reply_message' => null,
                    'status' => 'disabled',
                    'status_reason' => 'الرد الثابت غير مفعّل لهذا الجهاز',
                ]);

                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'disabled_or_empty']);
            }

            // Trigger gating — multi-select set; ANY enabled rule fires the
            // reply. 'all' covers every message; 'delayed' schedules its own
            // check regardless of the immediate rules.
            $triggers = array_values(array_filter(
                explode(',', (string) ($autoReply->trigger_mode ?: 'all')),
            ));
            $autoReplyTimezone = AutoReplySchedule::timezone($session->user?->timezone);
            $whFrom = $autoReply->work_hours_from ? substr((string) $autoReply->work_hours_from, 0, 5) : null;
            $whTo = $autoReply->work_hours_to ? substr((string) $autoReply->work_hours_to, 0, 5) : null;
            $fireNow = in_array('all', $triggers, true);

            if (!$fireNow && in_array('new_customer', $triggers, true)) {
                $incomingCount = WhatsAppMessage::where('conversation_id', $conversation->id)
                    ->where('direction', 'incoming')
                    ->count();
                $fireNow = $incomingCount <= 1;
            }
            if (!$fireNow && in_array('outside_hours', $triggers, true)) {
                $fireNow = $whFrom && $whTo && !$this->isWithinWorkHours($whFrom, $whTo, $autoReplyTimezone);
            }
            if (in_array('delayed', $triggers, true)) {
                // Defer: the reply goes out only if no agent answers within
                // response_delay_minutes. One pending check per conversation.
                $minutes = max(1, (int) ($autoReply->response_delay_minutes ?? 5));
                if (Cache::add("auto_reply_delayed:{$conversation->id}", true, ($minutes + 5) * 60)) {
                    SendDelayedAutoReplyJob::dispatch(
                        $autoReply->id,
                        $conversation->id,
                        $session->id,
                        $incomingMessage?->id,
                    )->delay(now()->addMinutes($minutes));
                }
            }
            if (!$fireNow) {
                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'trigger_not_matched']);
            }

            // Duplicate / already processed protection
            $dedupKey = "wa_incoming:{$session->id}:{$messageId}";
            if ($messageId && !Cache::add($dedupKey, true, 300)) {
                Log::info("Duplicate incoming message ignored: {$messageId}");
                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'duplicate']);
            }

            // 3. Prevent rapid loop/flood. Cache::add is atomic — rapid
            // webhook bursts run on parallel PHP workers, so a has()+put()
            // pair here could still queue two identical replies.
            $floodKey = "auto_reply_flood:{$session->id}:{$senderPhone}";
            // A pure outside-hours reply gets one window-length lock instead
            // of 30 seconds: a customer who sends several messages overnight
            // receives one polite reply, then the lock expires before the
            // next night's window starts.
            $floodTtlSeconds = 30;
            if (
                in_array('outside_hours', $triggers, true)
                && !in_array('all', $triggers, true)
                && $whFrom
            ) {
                $floodTtlSeconds = AutoReplySchedule::secondsUntilWorkHoursStart($whFrom, $autoReplyTimezone);
            }
            if ($autoReply->mode !== 'ai' && !Cache::add($floodKey, true, $floodTtlSeconds)) {
                Log::info("Auto reply suppressed for {$senderPhone} on session {$session->id} (loop/flood prevention)");
                WhatsAppAutoReplyLog::create([
                    'user_id' => $session->user_id,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'incoming_message_id' => $incomingMessage?->id,
                    'sender_phone' => $senderPhone,
                    'sender_name' => $senderName,
                    'incoming_message' => $body,
                    'reply_message' => $autoReply->reply_message,
                    'status' => 'cooldown',
                    'status_reason' => 'تم تخطي الرد لتكرار الرسائل في فترة قصيرة (Anti-flood)',
                ]);

                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'flood_cooldown']);
            }

            // 4. "Reply once per conversation" check if enabled
            $onceKey = "auto_reply_once:{$conversation->id}";
            if ($autoReply->reply_once && Cache::has($onceKey)) {
                Log::info("Auto reply suppressed for {$senderPhone} on conversation {$conversation->id} (reply_once active)");
                WhatsAppAutoReplyLog::create([
                    'user_id' => $session->user_id,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'incoming_message_id' => $incomingMessage?->id,
                    'sender_phone' => $senderPhone,
                    'sender_name' => $senderName,
                    'incoming_message' => $body,
                    'reply_message' => $autoReply->mode === 'ai' ? null : $autoReply->reply_message,
                    'status' => 'reply_once_skipped',
                    'status_reason' => 'تم الرد مسبقاً على هذه المحادثة (رد مرة واحدة)',
                ]);

                return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'reply_once_active']);
            }

            // Target address: use full JID if available
            $targetAddress = $data['from'];

            $delay = (int) ($autoReply->delay_seconds ?? 0);

            if ($autoReply->mode === 'ai') {
                if (!$incomingMessage || !$messageId) {
                    return response()->json(['success' => true, 'auto_replied' => false, 'reason' => 'ai_no_message_id']);
                }

                $log = WhatsAppAutoReplyLog::create([
                    'user_id' => $session->user_id,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'incoming_message_id' => $incomingMessage->id,
                    'sender_phone' => $senderPhone,
                    'sender_name' => $senderName,
                    'incoming_message' => $body,
                    'reply_message' => null,
                    'status' => 'ai_pending',
                    'status_reason' => 'تم استلام الرسالة وبانتظار معالجة الذكاء الاصطناعي',
                ]);

                $this->setTyping($session, $data['from'], true);
                GenerateAIReplyJob::dispatch($log->id);

                Log::info("AI auto reply queued for {$senderPhone} on session {$session->id}");

                return response()->json([
                    'success' => true,
                    'auto_replied' => true,
                    'mode' => 'ai',
                    'log_id' => $log->id,
                ]);
            }

            // Create queued outgoing static Auto Reply message
            $replyMessage = WhatsAppMessage::create([
                'user_id' => $session->user_id,
                'session_id' => $session->id,
                'conversation_id' => $conversation->id,
                'from' => $session->phone_number,
                'to' => $targetAddress,
                'message' => $autoReply->reply_message,
                'message_type' => 'text',
                'direction' => 'outgoing',
                'status' => WhatsAppMessage::STATUS_QUEUED,
                'queued_at' => now(),
                'timestamp' => now(),
            ]);

            // Create Auto Reply Log record
            WhatsAppAutoReplyLog::create([
                'user_id' => $session->user_id,
                'session_id' => $session->id,
                'conversation_id' => $conversation->id,
                'incoming_message_id' => $incomingMessage?->id,
                'sender_phone' => $senderPhone,
                'sender_name' => $senderName,
                'incoming_message' => $body,
                'reply_message' => $autoReply->reply_message,
                'status' => 'queued',
                'status_reason' => 'تمت جدولة الرد التلقائي بنجاح',
                'outgoing_message_id' => $replyMessage->id,
            ]);

            // Set the reply-once lock when that stricter mode is enabled.
            // The flood lock itself was already atomically acquired above.
            if ($autoReply->reply_once) {
                Cache::put($onceKey, true, 86400 * 30);
            }

            // Update auto reply stats
            $autoReply->increment('total_replies_sent');
            $autoReply->update(['last_reply_at' => now()]);

            // Dispatch job with user-configured delay
            if ($delay <= 0) {
                $delay = rand(1, 2);
            }

            // isAutoReply=true: bypasses the 60s anti-ban pacing and plan
            // quota so instant static replies actually send immediately.
            SendWhatsAppMessageJob::dispatch($replyMessage->id, false, true)->delay(now()->addSeconds($delay));

            Log::info("Auto reply scheduled for {$senderPhone} on session {$session->id} with delay {$delay}s");

            return response()->json([
                'success' => true,
                'auto_replied' => true,
                'mode' => 'static',
                'message_id' => $replyMessage->id,
                'delay' => $delay,
            ]);
        } catch (\Exception $e) {
            Log::error("Error processing message received webhook: " . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Error processing webhook',
                'error' => $e->getMessage(),
            ], 500);
        }
    }

    /**
     * Persist a WhatsApp status item (story). Called from messageReceived for
     * live `status@broadcast` traffic and from historySync for synced status
     * conversations. Idempotent on (session_id, message_id). The poster's
     * display name prefers the device owner's saved contact name — exactly
     * like WhatsApp shows it — falling back to pushname then the raw number.
     */
    private function recordStatus(WhatsAppSession $session, array $data): ?\App\Models\WhatsAppStatus
    {
        $fromMe = (bool) ($data['fromMe'] ?? false);
        $posterPhone = $fromMe
            ? preg_replace('/\D/', '', (string) $session->phone_number)
            : preg_replace('/\D/', '', (string) ($data['senderPhone'] ?? ''));

        // LID-posted status: resolve the phone via the stored lid→pn map,
        // falling back to a live usync query for posters not yet mapped.
        if (!$posterPhone && !empty($data['senderLid'])) {
            $pn = DB::table('whatsapp_lid_mappings')->where('lid', $data['senderLid'])->value('pn');
            if (!$pn) {
                try {
                    $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
                    $apiKey = config('services.whatsapp.api_key', 'wavixa-local-api-key-2026');
                    $res = Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                        ->timeout(10)
                        ->post("{$engineUrl}/internal/lid/resolve", [
                            'sessionId' => $session->session_token,
                            'lids' => [$data['senderLid']],
                        ]);
                    $pn = collect($res->json('mappings') ?: [])->first(fn ($v) => str_ends_with((string) $v, '@s.whatsapp.net'));
                    if ($pn) {
                        DB::table('whatsapp_lid_mappings')->updateOrInsert(
                            ['lid' => $data['senderLid']],
                            ['pn' => $pn, 'updated_at' => now(), 'created_at' => now()]
                        );
                    }
                } catch (\Throwable $e) {
                    Log::debug('status lid resolve failed: ' . $e->getMessage());
                }
            }
            $posterPhone = preg_replace('/\D/', '', explode('@', (string) ($pn ?: ''))[0]);
        }
        if (!$posterPhone) {
            // Last resort: the raw sender id is better than dropping the story.
            $posterPhone = preg_replace('/\D/', '', explode('@', (string) ($data['senderLid'] ?? ''))[0]);
        }
        if (!$posterPhone) return null;

        // Own-phone story echoes arrive as ordinary skmsg stanzas — the wmi
        // key (where key.fromMe lives) never reaches this layer — so the
        // engine reports them as incoming contact posts. If the poster is the
        // session's own number it IS our story, regardless of the wire flag.
        $ownPhone = preg_replace('/\D/', '', (string) $session->phone_number);
        if (!$fromMe && $posterPhone === $ownPhone) {
            $fromMe = true;
        }

        $posterJid = $fromMe
            ? $posterPhone . '@s.whatsapp.net'
            : (!empty($data['senderLid']) && empty($data['senderPhone'])
                ? $data['senderLid']
                : $posterPhone . '@s.whatsapp.net');

        $postedAt = !empty($data['msgTimestamp'])
            ? \Carbon\Carbon::createFromTimestamp((int) $data['msgTimestamp'])
            : now();

        // Saved contact name (what the owner actually calls them) → pushname → number.
        $contact = WhatsAppConversation::where('session_id', $session->id)
            ->where('contact_phone', $posterPhone)
            ->first()
            ?? WhatsAppConversation::where('user_id', $session->user_id)
                ->where('contact_phone', $posterPhone)
                ->first();
        $savedName = ($contact && $contact->contact_name && !preg_match('/^\+?\d+$/', trim($contact->contact_name)))
            ? $contact->contact_name
            : null;
        $posterName = $fromMe
            ? 'أنا'
            : ($savedName ?: ($data['senderName'] ?? null) ?: '+' . $posterPhone);

        $values = [
            'user_id' => $session->user_id,
            'poster_jid' => $posterJid,
            'poster_phone' => $posterPhone,
            'poster_name' => $posterName,
            'poster_avatar' => $contact?->contact_avatar,
            'is_mine' => $fromMe,
            'type' => $data['type'] ?? 'text',
            'body' => $data['body'] ?? null,
            'media_mime_type' => $data['mimeType'] ?? null,
            'posted_at' => $postedAt,
            'expires_at' => $postedAt->copy()->addHours(24),
        ];
        if (!empty($data['mediaUrl'])) {
            $values['media_url'] = $data['mediaUrl'];
        }
        if (!empty($data['mediaMeta']) && is_array($data['mediaMeta'])) {
            $values['media_meta'] = $data['mediaMeta'];
        }
        // @mentions on the incoming status — contextInfo.mentionedJid. When
        // OUR jid is in the list the viewer shows the «أُشرت فيها» chip.
        if (!empty($data['mentionedJids']) && is_array($data['mentionedJids'])) {
            $values['mentions'] = array_values($data['mentionedJids']);
        }

        $status = \App\Models\WhatsAppStatus::updateOrCreate(
            [
                'session_id' => $session->id,
                'message_id' => $data['messageId'] ?? ('st_' . uniqid()),
            ],
            $values
        );

        if ($status->wasRecentlyCreated) {
            try {
                event(new \App\Events\CrmRealtimeEvent($session->user_id, 'status.new', [
                    'status' => $status->toArray(),
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (status.new) failed: ' . $e->getMessage());
            }
        }

        return $status;
    }

    /**
     * Is "now" inside the configured working-hours window? Handles
     * overnight ranges (18:00 → 09:00) as well as normal ones.
     */
    private function isWithinWorkHours(string $from, string $to, string $timezone = 'UTC'): bool
    {
        return AutoReplySchedule::isWithinWorkHours($from, $to, $timezone);
    }

    private function setTyping(?WhatsAppSession $session, string $contactJid, bool $composing): void
    {
        if (!$session) {
            return;
        }

        try {
            $serviceUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3002'), '/');
            $nodeUserId = $session->nodeUserId();
            $state = $composing ? 'composing' : 'paused';

            Http::timeout(10)
                ->withHeaders([
                    'Authorization' => 'Bearer ' . config('services.whatsapp.api_key'),
                ])
                ->post("{$serviceUrl}/api/whatsapp/send-presence", [
                    'userId' => $nodeUserId,
                    'to' => $contactJid,
                    'state' => $state,
                ]);
        } catch (\Throwable $e) {
            Log::warning("Webhook presence failed for {$contactJid}: " . $e->getMessage());
        }
    }

    /**
     * Reply-to-a-status detection for chat bubbles. Two signals:
     *  - the quoted stanza id matches a whatsapp_statuses.message_id on this
     *    session (covers replies to our story AND phone echoes of our reply
     *    to someone else's — both rows live in the same table);
     *  - contextInfo.remoteJid === 'status@broadcast' (the wire marker the
     *    engine forwards as replyToRemoteJid) — catches statuses we never
     *    stored, e.g. a reply to a story posted from the phone app.
     * Returns null for ordinary chat quotes. `is_mine_guess` lets the app
     * deep-link into the حالتي ring even without a row match: an incoming
     * reply is always to OUR status.
     */
    private function statusQuotePayload(WhatsAppSession $session, ?string $stanzaId, ?string $remoteJid, bool $fromMe): ?array
    {
        if (!$stanzaId && $remoteJid !== 'status@broadcast') {
            return null;
        }
        $status = $stanzaId
            ? \App\Models\WhatsAppStatus::where('session_id', $session->id)
                ->where('message_id', $stanzaId)->first()
            : null;
        if (!$status && $remoteJid !== 'status@broadcast') {
            return null;
        }
        return [
            'status_id' => $status?->id,
            'is_mine' => $status ? (bool) $status->is_mine : !$fromMe,
            'type' => $status?->type,
            'body' => $status?->body,
            'media_url' => $status?->media_url,
            'poster_name' => $status?->poster_name,
            'deleted_at' => $status?->deleted_at?->toIso8601String(),
        ];
    }
}
