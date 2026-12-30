<?php

namespace App\Services;

use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSendAttempt;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class WhatsAppEngineReconciler
{
    public const STATUS_RANK = [
        'failed' => 0,
        'ambiguous' => 1,
        'pending' => 1,
        'queued' => 1,
        'processing' => 1,
        'retrying' => 1,
        'sent' => 2,
        'delivered' => 3,
        'read' => 4,
    ];

    public static function statusRank(?string $status): int
    {
        return self::STATUS_RANK[$status ?? ''] ?? 0;
    }

    /**
     * Classify an engine failure deterministically so permanent recipient/auth
     * errors fail fast instead of spinning 1000 times, and post-dispatch
     * timeouts are treated as ambiguous rather than blindly retried.
     *
     * @return 'in_flight'|'transient'|'ambiguous'|'definite'
     */
    public static function classifyResponse(Response $response): string
    {
        $status = $response->status();
        $json = $response->json();
        $code = is_array($json) ? strtoupper((string) ($json['code'] ?? '')) : '';
        $message = is_array($json) ? (string) ($json['message'] ?? '') : $response->body();

        return self::classifyError($status, $code, $message);
    }

    public static function classifyError(int $httpStatus, ?string $code, string $message): string
    {
        $code = strtoupper((string) $code);

        if ($code === 'DUPLICATE_IN_FLIGHT') {
            return 'in_flight';
        }
        if ($code === 'ENGINE_TIMEOUT' || $code === 'SEND_AMBIGUOUS' || $httpStatus === 504) {
            return 'ambiguous';
        }
        if (in_array($code, [
            'NO_REACHABLE_DEVICES',
            'ENCRYPT_FAILED',
            'CONSENT_REJECTED',
            'INVALID_INTERACTIVE',
            'INVALID_DESTINATION',
        ], true)) {
            return 'definite';
        }
        if (in_array($code, [
            'RATE_LIMITED',
            'NOT_AUTHENTICATED',
            'CONNECTION_LOST',
        ], true)) {
            return 'transient';
        }

        if ($httpStatus === 429 || $httpStatus === 502 || $httpStatus === 503) {
            return 'transient';
        }
        if ($httpStatus === 409) {
            // Session not connected / not live is transient (wait for reconnect),
            // unless explicit duplicate code handled above.
            return 'transient';
        }
        if ($httpStatus >= 400 && $httpStatus < 500) {
            return 'definite';
        }

        if ($httpStatus === 0) {
            // ConnectionException: cURL 28 = timed out after sending request (ambiguous);
            // cURL 7 = connection refused before engine processed request (transient).
            if (stripos($message, 'cURL error 7') !== false || stripos($message, 'Failed to connect') !== false) {
                return 'transient';
            }
            if (stripos($message, 'timed out') !== false || stripos($message, 'cURL error 28') !== false) {
                return 'ambiguous';
            }
            return 'transient';
        }

        // HTTP 500: ONLY transient if it explicitly reports a transient socket/session state.
        foreach (['not active', 'not connected', 'not live', 'Connection Closed', 'Stream Errored', 'Connection Terminated', 'Connection was lost', 'socket not open'] as $needle) {
            if (mb_stripos($message, $needle) !== false) {
                return 'transient';
            }
        }
        if (mb_stripos($message, 'timed out') !== false) {
            return 'ambiguous';
        }

        return 'definite';
    }

    public static function classifyThrowable(\Throwable $e): string
    {
        if ($e instanceof ConnectionException) {
            return self::classifyError(0, null, $e->getMessage());
        }
        return self::classifyError(0, null, $e->getMessage());
    }

    /**
     * Ask the engine for the durable persisted state of an idempotency token.
     */
    public function queryEngineIdempotency(string $sessionToken, string $idempotencyKey): ?array
    {
        $engineUrl = rtrim((string) config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
        $apiKey = (string) config('services.whatsapp.api_key');

        try {
            $res = Http::timeout(5)
                ->withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                ->get("{$engineUrl}/internal/idempotency/" . rawurlencode($sessionToken) . '/' . rawurlencode($idempotencyKey));
            if (!$res->successful()) {
                return null;
            }
            $data = $res->json();
            return is_array($data) ? $data : null;
        } catch (\Throwable $e) {
            Log::debug('Engine idempotency lookup failed: ' . $e->getMessage());
            return null;
        }
    }

    /**
     * Reconcile a pending/processing/ambiguous message against the DB and engine
     * idempotency store before allowing any retry or marking failed.
     *
     * @return 'already_sent'|'in_flight'|'not_sent'|'ambiguous'
     */
    public function reconcile(WhatsAppMessage $message, ?string $channel = 'reconcile'): string
    {
        $fresh = $message->fresh();
        if ($fresh) {
            $message = $fresh;
        }

        if (in_array($message->status, [
            WhatsAppMessage::STATUS_SENT,
            WhatsAppMessage::STATUS_DELIVERED,
            WhatsAppMessage::STATUS_READ,
        ], true) && !empty($message->message_id)) {
            return 'already_sent';
        }

        $session = $message->session;
        if (!$session || !$message->idempotency_key) {
            return $message->status === WhatsAppMessage::STATUS_FAILED ? 'not_sent' : 'ambiguous';
        }

        $state = $this->queryEngineIdempotency($session->nodeUserId(), $message->idempotency_key);
        if (!$state) {
            return $message->status === WhatsAppMessage::STATUS_FAILED ? 'not_sent' : 'ambiguous';
        }

        $engState = (string) ($state['state'] ?? 'unknown');
        if ($engState === 'sent' && !empty($state['messageId'])) {
            $attempt = WhatsAppSendAttempt::start($message->id, $channel ?? 'reconcile', $message->idempotency_key);
            $promoted = $this->promoteSentRow($message, (string) $state['messageId']);
            $attempt?->finish('deduped', ['external_message_id' => $promoted->message_id]);
            $this->syncConversationAndBroadcast($promoted);
            return 'already_sent';
        }

        if ($engState === 'sending') {
            return 'in_flight';
        }

        if ($engState === 'failed') {
            return 'not_sent';
        }

        // 'unknown' after a prior timeout means engine restarted/evicted before
        // persisting 'sent' or failed before recording — cannot prove non-delivery
        // if row was already marked ambiguous.
        return $message->status === WhatsAppMessage::STATUS_AMBIGUOUS ? 'ambiguous' : 'not_sent';
    }

    /**
     * Atomically promote a placeholder/outbox row to 'sent' (forward-only)
     * under the shared wa_msg_sent lock, merging with any webhook-created twin.
     */
    public function promoteSentRow(WhatsAppMessage $row, string $messageId, array $extraFields = []): WhatsAppMessage
    {
        $sessionId = (int) ($row->session_id ?? 0);
        $isMysql = DB::getDriverName() === 'mysql';
        $lockName = 'wa_msg_sent_' . sha1($sessionId . '|' . $messageId);
        $locked = $isMysql ? (int) (DB::select('SELECT GET_LOCK(?, 10) AS l', [$lockName])[0]->l ?? 0) : 0;

        try {
            $existing = WhatsAppMessage::where('message_id', $messageId)
                ->when($sessionId > 0, fn ($q) => $q->where('session_id', $sessionId))
                ->first();

            if ($existing && $existing->id !== $row->id) {
                $targetStatus = self::statusRank($existing->status) >= self::statusRank(WhatsAppMessage::STATUS_SENT)
                    ? $existing->status
                    : WhatsAppMessage::STATUS_SENT;

                $mergedPayload = array_merge(
                    is_array($existing->payload) ? $existing->payload : [],
                    is_array($row->payload) ? $row->payload : []
                );

                $patch = array_filter([
                    'conversation_id' => $existing->conversation_id ?: $row->conversation_id,
                    'sent_by_user_id' => $existing->sent_by_user_id ?: $row->sent_by_user_id,
                    'origin' => $existing->origin ?: $row->origin,
                    'idempotency_key' => $existing->idempotency_key ?: $row->idempotency_key,
                    'media_url' => $existing->media_url ?: $row->media_url,
                    'media_caption' => $existing->media_caption ?: $row->media_caption,
                    'media_mime_type' => $existing->media_mime_type ?: $row->media_mime_type,
                    'media_size' => $existing->media_size ?: $row->media_size,
                    'media_meta' => $existing->media_meta ?: $row->media_meta,
                    'reply_to_id' => $existing->reply_to_id ?: $row->reply_to_id,
                    'mentioned_jids' => $existing->mentioned_jids ?: $row->mentioned_jids,
                    'is_forwarded' => $existing->is_forwarded || $row->is_forwarded,
                    'status' => $targetStatus,
                    'error_message' => null,
                    'completed_at' => $existing->completed_at ?: now(),
                    'sent_at' => $existing->sent_at ?: now(),
                ], fn ($v) => $v !== null && $v !== '');

                if ($mergedPayload) {
                    $patch['payload'] = $mergedPayload;
                }
                foreach ($extraFields as $k => $v) {
                    if ($v !== null && ($k !== 'status' || self::statusRank($v) > self::statusRank($patch['status']))) {
                        $patch[$k] = $v;
                    }
                }

                // Move send attempts to surviving row, clear unique key before deleting placeholder
                WhatsAppSendAttempt::where('whatsapp_message_id', $row->id)
                    ->update(['whatsapp_message_id' => $existing->id]);
                $row->delete();

                $existing->update($patch);
                return $existing->fresh() ?? $existing;
            }

            $freshRow = $row->fresh() ?? $row;
            $nextStatus = self::statusRank($freshRow->status) >= self::statusRank(WhatsAppMessage::STATUS_SENT)
                ? $freshRow->status
                : WhatsAppMessage::STATUS_SENT;

            $update = array_merge([
                'message_id' => $messageId,
                'status' => $nextStatus,
                'completed_at' => $freshRow->completed_at ?: now(),
                'sent_at' => $freshRow->sent_at ?: now(),
                'error_message' => null,
            ], $extraFields);
            $update['status'] = $nextStatus;

            $freshRow->update($update);
            return $freshRow->fresh() ?? $freshRow;
        } finally {
            if ($locked) {
                DB::select('SELECT RELEASE_LOCK(?)', [$lockName]);
            }
        }
    }

    public function syncConversationAndBroadcast(WhatsAppMessage $msg): void
    {
        if (!$msg->conversation_id) {
            return;
        }
        $conv = WhatsAppConversation::find($msg->conversation_id);
        if ($conv && $conv->last_message_at && $msg->timestamp && $conv->last_message_at->lte($msg->timestamp)) {
            $patch = ['last_message_status' => $msg->status];
            // Engine-side outgoing sends (auto-replies, scheduled/campaign
            // messages) never echo back through the webhook, so nothing
            // promoted them into the list preview — overnight auto-replied
            // chats looked unanswered in the chat list even though the
            // reply had actually gone out (owner-reported 2026-12-20).
            // unread_count is deliberately untouched: a system send is
            // not a human view of the thread.
            if ($msg->direction === 'outgoing' && in_array($msg->status, [
                WhatsAppMessage::STATUS_SENT,
                WhatsAppMessage::STATUS_DELIVERED,
                WhatsAppMessage::STATUS_READ,
            ], true)) {
                $patch['last_message'] = $msg->message_type === 'text'
                    ? (string) $msg->message
                    : ($msg->message ?: "[{$msg->message_type}]");
                $patch['last_message_at'] = $msg->timestamp;
                $patch['last_message_direction'] = 'outgoing';
                $patch['last_message_type'] = $msg->message_type;
            }
            $conv->update($patch);
        }
        try {
            event(new \App\Events\CrmRealtimeEvent($msg->user_id, 'message.status', [
                'status' => $msg->status,
                'items' => [[
                    'conversation_id' => $msg->conversation_id,
                    'message_id' => $msg->id,
                    'external_message_id' => $msg->message_id,
                    'status' => $msg->status,
                    'error_message' => $msg->error_message,
                    'conversation_last_status' => $msg->status,
                ]],
            ]));
        } catch (\Throwable $e) {
            Log::debug('Reconciler broadcast failed: ' . $e->getMessage());
        }
    }
}
