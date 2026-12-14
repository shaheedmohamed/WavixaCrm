<?php

namespace App\Console\Commands;

use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use App\Services\WhatsAppEngineReconciler;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class HealStuckWhatsAppSends extends Command
{
    protected $signature = 'whatsapp:heal-stuck-sends
                            {--minutes=5 : Flag/heal CRM rows stuck on "sent" for at least this long}
                            {--max-age=24 : Rows older than this many hours are marked failed instead}
                            {--limit=25 : Max conversations to process per pass}
                            {--dry-run : Report candidates without modifying}';

    protected $description = 'Reconcile ambiguous/stale processing sends, reset diverged peer sessions once (without blind duplicate resends), and fail hopeless stuck rows.';

    private const CRM_ORIGINS = [
        WhatsAppMessage::ORIGIN_CRM_HUMAN,
        WhatsAppMessage::ORIGIN_CRM_BOT,
        WhatsAppMessage::ORIGIN_CRM_CAMPAIGN,
        WhatsAppMessage::ORIGIN_CRM_API,
        WhatsAppMessage::ORIGIN_CRM_SCHEDULED,
        WhatsAppMessage::ORIGIN_CRM_FORWARD,
    ];

    public function handle(WhatsAppEngineReconciler $reconciler): int
    {
        $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
        $apiKey = config('services.whatsapp.api_key');
        $minAge = max(1, (int) $this->option('minutes'));
        $maxAgeHours = max(1, (int) $this->option('max-age'));
        $dry = (bool) $this->option('dry-run');

        // 1. Reconcile ambiguous / stale processing rows deterministically via engine idempotency store.
        $reconciled = 0;
        $staleAmbiguous = WhatsAppMessage::where('direction', 'outgoing')
            ->whereIn('status', [WhatsAppMessage::STATUS_AMBIGUOUS, WhatsAppMessage::STATUS_PROCESSING])
            ->where(function ($q) {
                $q->where('status', WhatsAppMessage::STATUS_AMBIGUOUS)
                    ->where('updated_at', '<', now()->subSeconds(30))
                    ->orWhere(function ($q2) {
                        $q2->where('status', WhatsAppMessage::STATUS_PROCESSING)
                            ->where('processed_at', '<', now()->subMinutes(5));
                    });
            })
            ->orderBy('id')
            ->limit(50)
            ->get();

        foreach ($staleAmbiguous as $msg) {
            // Legacy hijacked phone_echo rows (e.g. SuqLive :86 echoes picked up by old 3EB0% matcher)
            // must NEVER be resent or kept spinning in processing.
            if ($msg->origin === WhatsAppMessage::ORIGIN_PHONE_ECHO) {
                if (!$dry) {
                    $msg->update([
                        'status' => WhatsAppMessage::STATUS_FAILED,
                        'failed_at' => now(),
                        'error_message' => 'رسالة صادرة من جهاز آخر — تم إيقاف إعادة المحاولة',
                    ]);
                }
                $reconciled++;
                continue;
            }

            if ($dry) {
                $this->info("Would reconcile {$msg->status} msg {$msg->id}");
                $reconciled++;
                continue;
            }

            $resState = $reconciler->reconcile($msg, 'reconcile');
            if ($resState === 'already_sent') {
                $reconciled++;
                continue;
            }
            if ($msg->status === WhatsAppMessage::STATUS_PROCESSING && $resState === 'not_sent') {
                $msg->update([
                    'status' => WhatsAppMessage::STATUS_FAILED,
                    'failed_at' => now(),
                    'error_message' => 'توقفت محاولة الإرسال قبل التسليم — يرجى إعادة المحاولة',
                ]);
                $reconciler->syncConversationAndBroadcast($msg);
                $reconciled++;
            } elseif ($msg->status === WhatsAppMessage::STATUS_PROCESSING && $msg->processed_at && $msg->processed_at->lt(now()->subMinutes(15))) {
                $msg->update([
                    'status' => WhatsAppMessage::STATUS_AMBIGUOUS,
                    'error_message' => 'تجاوزت محاولة الإرسال الوقت المحدد — يرجى التحقق',
                ]);
                $reconciler->syncConversationAndBroadcast($msg);
                $reconciled++;
            }
        }

        // 2. Mark 'sent' rows older than --max-age hours as failed (only if never confirmed delivered).
        $staleCutoff = now()->subHours($maxAgeHours);
        if (!$dry) {
            $failedCount = WhatsAppMessage::where('direction', 'outgoing')
                ->where('status', WhatsAppMessage::STATUS_SENT)
                ->where('created_at', '<', $staleCutoff)
                ->update([
                    'status' => WhatsAppMessage::STATUS_FAILED,
                    'failed_at' => now(),
                    'error_message' => 'تعذر التسليم — لم تصل للعميل خلال ' . $maxAgeHours . ' ساعة',
                ]);
            if ($failedCount > 0) {
                Log::warning("whatsapp:heal-stuck-sends marked {$failedCount} stale 'sent' row(s) failed");
                $this->warn("Marked {$failedCount} stale 'sent' row(s) as failed.");
            }
        }

        // 3. Proactive one-time peer session reset for CRM-authored 1:1 rows stuck on 'sent'.
        //    IMPORTANT: Never match bare `message_id LIKE '3EB0%'` (other linked devices like
        //    SuqLive also mint 3EB0 IDs), and NEVER clear message_id or auto-dispatch duplicate
        //    stanzas — resetting the peer session heals future sends cleanly without doubling
        //    messages for customers who were simply offline for a few minutes.
        $cutoff = now()->subMinutes($minAge);
        $rows = WhatsAppMessage::query()
            ->select('whatsapp_messages.*')
            ->join('whatsapp_conversations as c', 'c.id', '=', 'whatsapp_messages.conversation_id')
            ->join('whatsapp_sessions as s', 's.id', '=', 'whatsapp_messages.session_id')
            ->where('whatsapp_messages.direction', 'outgoing')
            ->where('whatsapp_messages.status', WhatsAppMessage::STATUS_SENT)
            ->where(function ($q) {
                $q->whereNull('whatsapp_messages.origin')
                    ->orWhere('whatsapp_messages.origin', '!=', WhatsAppMessage::ORIGIN_PHONE_ECHO);
            })
            ->where(function ($q) {
                $q->whereIn('whatsapp_messages.origin', self::CRM_ORIGINS)
                    ->orWhereNotNull('whatsapp_messages.queued_at')
                    ->orWhereNotNull('whatsapp_messages.sent_by_user_id');
            })
            ->where('whatsapp_messages.created_at', '>=', $staleCutoff)
            ->where('whatsapp_messages.created_at', '<', $cutoff)
            ->where('s.status', 'connected')
            ->whereNotNull('s.session_token')
            ->whereColumn('s.user_id', 'whatsapp_messages.user_id')
            ->where('c.contact_jid', 'not like', '%@g.us')
            ->orderBy('whatsapp_messages.id')
            ->get();

        $byConv = [];
        foreach ($rows as $row) {
            $byConv[$row->conversation_id] = $row;
        }

        $resetCount = 0;
        $skipped = 0;

        foreach ($byConv as $convId => $row) {
            if ($resetCount >= (int) $this->option('limit')) {
                break;
            }

            $payload = is_array($row->payload) ? $row->payload : (json_decode((string) $row->payload, true) ?: []);
            if (!empty($payload['peer_reset_at'])) {
                $skipped++;
                continue;
            }

            $laneProven = WhatsAppMessage::where('conversation_id', $convId)
                ->where('direction', 'outgoing')
                ->where('id', '>', $row->id)
                ->whereIn('status', [WhatsAppMessage::STATUS_DELIVERED, WhatsAppMessage::STATUS_READ])
                ->where(function ($q) {
                    $q->whereIn('origin', self::CRM_ORIGINS)
                        ->orWhereNotNull('queued_at')
                        ->orWhereNotNull('sent_by_user_id');
                })
                ->exists();
            if ($laneProven) {
                $skipped++;
                continue;
            }

            $conv = WhatsAppConversation::find($convId);
            $session = WhatsAppSession::find($row->session_id);
            $jid = $conv?->contact_jid ?: $row->to;
            if (!$conv || !$session || !$jid) {
                $skipped++;
                continue;
            }

            $this->info("conv {$convId} ({$jid}) — stuck CRM msg {$row->id} since {$row->created_at}, resetting peer session");

            if ($dry) {
                $resetCount++;
                continue;
            }

            try {
                $reset = Http::timeout(15)
                    ->withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                    ->post("{$engineUrl}/internal/sessions/{$session->session_token}/peer/reset", [
                        'jid' => $jid,
                    ]);
                Log::info("whatsapp:heal-stuck-sends peer reset conv {$convId} jid {$jid}: HTTP {$reset->status()} " . json_encode($reset->json()));
            } catch (\Throwable $e) {
                Log::warning("whatsapp:heal-stuck-sends peer reset failed conv {$convId}: {$e->getMessage()}");
            }

            $row->update([
                'payload' => array_merge($payload, [
                    'peer_reset_at' => now()->toDateTimeString(),
                    'delivery_warning' => true,
                ]),
            ]);

            $resetCount++;
        }

        $this->info("Done — reconciled {$reconciled}, peer-reset {$resetCount}, skipped {$skipped} conv(s).");

        return self::SUCCESS;
    }
}
