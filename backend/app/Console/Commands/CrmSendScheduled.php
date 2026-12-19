<?php

namespace App\Console\Commands;

use App\Models\CrmScheduledMessage;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSendAttempt;
use App\Services\WhatsAppEngineReconciler;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Deliver due crm_scheduled_messages — text rows an agent parked for later.
 * Runs every minute via the scheduler; each send goes through the same engine
 * route a live send uses so delivery receipts/status flow normally.
 */
class CrmSendScheduled extends Command
{
    protected $signature = 'crm:send-scheduled';
    protected $description = 'Send due scheduled CRM WhatsApp messages';

    public function handle(): int
    {
        $engineUrl = rtrim((string) env('WHATSAPP_SERVICE_URL', 'http://127.0.0.1:3005'), '/');
        // Canonical key path — config is CACHED in production, and Laravel
        // skips loading .env entirely once it is, so bare env() returns
        // null here and every send 401s («Invalid service authentication
        // secret»). This is what silently killed scheduled messages since
        // the feature shipped (first failure was env('WHATSAPP_API_KEY'),
        // a variable that never existed at all).
        $apiKey = config('services.whatsapp.api_key', env('WHATSAPP_SERVICE_API_KEY'));

        $due = CrmScheduledMessage::where('status', 'pending')
            ->where('send_at', '<=', now())
            ->orderBy('send_at')
            ->limit(50)
            ->get();

        foreach ($due as $row) {
            // Claim the row so a second overlapping run can't double-send.
            $claimed = CrmScheduledMessage::where('id', $row->id)
                ->where('status', 'pending')
                ->update(['status' => 'sending']) > 0;
            if (!$claimed) continue;

            try {
                $conv = $row->conversation;
                $session = $conv?->session;
                if (!$conv || !$session || !$session->session_token) {
                    throw new \RuntimeException('no live session');
                }

                $dest = $conv->contact_jid
                    ?: (preg_replace('/\D/', '', (string) $conv->contact_phone) . '@s.whatsapp.net');
                $idemKey = 'sched_' . $row->id;
                $reconciler = app(WhatsAppEngineReconciler::class);

                $msg = WhatsAppMessage::where('session_id', $session->id)
                    ->where('idempotency_key', $idemKey)
                    ->first();
                if ($msg && $reconciler->reconcile($msg, 'crm_scheduled') === 'already_sent') {
                    $row->update(['status' => 'sent', 'sent_message_id' => $msg->id]);
                    continue;
                }
                if (!$msg) {
                    $msg = WhatsAppMessage::create([
                        'user_id' => $conv->user_id,
                        'sent_by_user_id' => $row->user_id,
                        'session_id' => $session->id,
                        'conversation_id' => $conv->id,
                        'from' => $session->phone_number,
                        'to' => $dest,
                        'message' => $row->body,
                        'message_type' => 'text',
                        'message_id' => null,
                        'idempotency_key' => $idemKey,
                        'direction' => 'outgoing',
                        'origin' => WhatsAppMessage::ORIGIN_CRM_SCHEDULED,
                        'status' => WhatsAppMessage::STATUS_PENDING,
                        'sent_at' => now(),
                        'timestamp' => now(),
                    ]);
                }

                $attempt = WhatsAppSendAttempt::start($msg->id, 'crm_scheduled', $idemKey);

                $res = Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                    ->timeout(75)
                    ->post("{$engineUrl}/api/whatsapp/send-message", [
                        'sessionId' => $session->session_token,
                        'to' => $dest,
                        'message' => $row->body,
                        'type' => 'text',
                        'clientMessageId' => $idemKey,
                    ]);

                $engineData = $res->json();
                if (!$res->successful() || !($engineData['success'] ?? false)) {
                    $err = (string) ($engineData['message'] ?? ('HTTP ' . $res->status()));
                    $kind = WhatsAppEngineReconciler::classifyResponse($res);
                    if ($kind === 'ambiguous' && $reconciler->reconcile($msg, 'crm_scheduled') === 'already_sent') {
                        $msg = $msg->fresh() ?? $msg;
                        $attempt?->finish('deduped', ['http_status' => $res->status(), 'external_message_id' => $msg->message_id]);
                        $row->update(['status' => 'sent', 'sent_message_id' => $msg->id]);
                        continue;
                    }
                    $msg->update([
                        'status' => $kind === 'ambiguous' ? WhatsAppMessage::STATUS_AMBIGUOUS : WhatsAppMessage::STATUS_FAILED,
                        'error_message' => mb_substr($err, 0, 500),
                    ]);
                    $attempt?->finish($kind === 'ambiguous' ? 'ambiguous' : 'failed_definite', ['http_status' => $res->status(), 'error_message' => $err]);
                    throw new \RuntimeException('engine rejected send: ' . $err);
                }
                $messageId = $engineData['messageId'] ?? ('out_' . uniqid());
                $msg = $reconciler->promoteSentRow($msg, $messageId, [
                    'origin' => WhatsAppMessage::ORIGIN_CRM_SCHEDULED,
                    'idempotency_key' => $idemKey,
                ]);
                $attempt?->finish(!empty($engineData['deduped']) ? 'deduped' : 'accepted', [
                    'http_status' => $res->status(),
                    'external_message_id' => $msg->message_id,
                ]);

                $conv->update([
                    'last_message' => $row->body,
                    'last_message_at' => now(),
                    'last_message_type' => 'text',
                    'last_message_direction' => 'outgoing',
                    'last_message_status' => 'sent',
                ]);

                try {
                    event(new \App\Events\CrmRealtimeEvent($conv->user_id, 'message.new', [
                        'conversation_id' => $conv->id,
                        'message' => $msg->toArray(),
                        'conversation' => $conv->only([
                            'id', 'last_message', 'last_message_at', 'last_message_type',
                            'last_message_direction', 'last_message_status', 'unread_count',
                        ]),
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('scheduled broadcast failed: ' . $e->getMessage());
                }

                $row->update(['status' => 'sent', 'sent_message_id' => $msg->id]);
            } catch (\Throwable $e) {
                $row->update(['status' => 'failed', 'fail_reason' => mb_substr($e->getMessage(), 0, 250)]);
                Log::warning("crm:send-scheduled failed for #{$row->id}: " . $e->getMessage());
            }
        }

        return self::SUCCESS;
    }
}
