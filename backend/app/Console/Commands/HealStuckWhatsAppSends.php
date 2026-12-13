<?php

namespace App\Console\Commands;

use App\Jobs\SendWhatsAppMessageJob;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class HealStuckWhatsAppSends extends Command
{
    protected $signature = 'whatsapp:heal-stuck-sends
                            {--minutes=60 : Retry text rows stuck on "sent" for at least this long}
                            {--max-age=24 : Rows older than this many hours are marked failed instead}
                            {--limit=25 : Max conversations to heal per pass}
                            {--dry-run : Report candidates without sending}';

    protected $description = 'Resend 1:1 messages stuck on "sent" after resetting the pairwise crypto session on the engine; mark hopeless ones failed.';

    /**
     * Sends that sit on 'sent' mean the server acked the stanza but no device
     * ever confirmed delivery. The dominant cause is a diverged pairwise
     * signal session: the peer can't decrypt and, while it stays offline or
     * never opens the chat, never issues a retry receipt — so nothing heals
     * on its own and the employee just sees a dead single-check. The heal:
     * drop the engine's session records for that peer (the next send
     * re-establishes against the peer's current bundle as a fresh pkmsg),
     * then resend through the normal job path so throttling/dedupe/webhooks
     * behave like any other send. The old row is stamped failed so the board
     * reflects that its copy never arrived; the new row is the live bubble.
     */
    public function handle(): int
    {
        $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
        $apiKey = config('services.whatsapp.api_key');
        $minAge = (int) $this->option('minutes');
        $maxAgeHours = (int) $this->option('max-age');
        $dry = (bool) $this->option('dry-run');

        // Rows so old they will never meaningfully deliver get stamped failed —
        // a forever-'sent' row is the lie employees kept reporting as
        // "الرسايل مش بتوصل". Receipt rank-guards keep real deliveries intact.
        $staleCutoff = now()->subHours($maxAgeHours);
        $failedCount = WhatsAppMessage::where('direction', 'outgoing')
            ->where('status', WhatsAppMessage::STATUS_SENT)
            ->where('created_at', '<', $staleCutoff)
            ->update([
                'status' => WhatsAppMessage::STATUS_FAILED,
                'error_message' => 'تعذر التسليم — لم تصل للعميل خلال ' . $maxAgeHours . ' ساعة',
            ]);
        if ($failedCount > 0) {
            Log::warning("whatsapp:heal-stuck-sends marked {$failedCount} stale 'sent' row(s) failed");
            $this->warn("Marked {$failedCount} stale 'sent' row(s) as failed.");
        }

        // Candidates: text sends stuck at least --minutes, on a connected
        // session, in a non-group conversation, not already healed twice.
        $cutoff = now()->subMinutes($minAge);
        $rows = WhatsAppMessage::query()
            ->select('whatsapp_messages.*')
            ->join('whatsapp_conversations as c', 'c.id', '=', 'whatsapp_messages.conversation_id')
            ->join('whatsapp_sessions as s', 's.id', '=', 'whatsapp_messages.session_id')
            ->where('whatsapp_messages.direction', 'outgoing')
            ->where('whatsapp_messages.status', WhatsAppMessage::STATUS_SENT)
            // Every resendable type — a stuck image/doc is the same dead
            // pairwise-session symptom as stuck text and must auto-recover
            // the same way (2026-12-13: Reham's image sat 'sent' 8h while
            // the text-only filter hid it). 'interactive' stays out — its
            // buttons can't be re-fetched safely.
            ->whereIn('whatsapp_messages.message_type', ['text', 'image', 'video', 'voice', 'document', 'location', 'contact'])
            // Only rows THIS system actually sent — fromMe echoes of sends
            // made by OTHER devices on the account (e.g. the store's own
            // sender) carry neither queued_at nor sent_by_user_id and are NOT
            // ours to retry: healing them re-delivers the store's order
            // notifications from whatever session the job falls back to
            // (2026-12-12: owner's number got billed for the pharmacy's
            // courier notifications all night). App sends go synchronous
            // (queued_at IS NULL) but DO stamp sent_by_user_id — requiring
            // either column covers every row we authored while still
            // excluding foreign echoes.
            ->where(function ($q) {
                $q->whereNotNull('whatsapp_messages.queued_at')
                    ->orWhereNotNull('whatsapp_messages.sent_by_user_id');
            })
            ->where('whatsapp_messages.created_at', '>=', $staleCutoff)
            ->where('whatsapp_messages.created_at', '<', $cutoff)
            ->where('s.status', 'connected')
            ->whereNotNull('s.session_token')
            // Never heal a row stamped onto another account's session — that
            // is the exact leak signature from 2026-12-12.
            ->whereColumn('s.user_id', 'whatsapp_messages.user_id')
            ->where('c.contact_jid', 'not like', '%@g.us')
            // Phantom echo-twins: a sibling row carrying the SAME message_id
            // already reached delivered/read — this row is the webhook's
            // duplicate insert, not a failed send; resending it double-delivers.
            ->whereNotExists(function ($q) {
                $q->select(DB::raw(1))
                    ->from('whatsapp_messages as m2')
                    ->whereColumn('m2.message_id', 'whatsapp_messages.message_id')
                    ->whereIn('m2.status', [WhatsAppMessage::STATUS_DELIVERED, WhatsAppMessage::STATUS_READ]);
            })
            ->orderBy('whatsapp_messages.id')
            ->get();

        // One heal per conversation per pass — the newest stuck row carries
        // the resend; older ones in the same conv get covered by the same
        // session reset and are left for receipts or the stale-fail sweep.
        $byConv = [];
        foreach ($rows as $row) {
            $byConv[$row->conversation_id] = $row; // latest id wins
        }

        $healed = 0;
        $skipped = 0;

        foreach ($byConv as $convId => $row) {
            if ($healed >= (int) $this->option('limit')) {
                break;
            }

            $payload = is_array($row->payload) ? $row->payload : (json_decode((string) $row->payload, true) ?: []);
            $attempts = (int) ($payload['heal_attempts'] ?? 0);
            if ($attempts >= 2) {
                $skipped++;
                continue;
            }

            // Exponential backoff per attempt: a FIRST resend still sitting on
            // 'sent' after the session reset means the peer is simply offline —
            // the poisoned-session case delivers within seconds of the reset.
            // Retrying every pass only stacks copies on the server queue that
            // all land at once when the peer reconnects (2026-12-10: customers
            // got 3 identical messages, "الرسايل بتوصل اكتر من مره لوحدها").
            $requiredMinutes = $minAge * (int) pow(6, $attempts); // 5min → 30min
            if ($row->created_at->diffInMinutes(now()) < $requiredMinutes) {
                $skipped++;
                continue;
            }

            // A newer outgoing in this conv that already reached the customer
            // proves the lane works — the stuck row is a stale ack echo, not a
            // dead session; leave it for the stale-fail sweep instead.
            $laneProven = WhatsAppMessage::where('conversation_id', $convId)
                ->where('direction', 'outgoing')
                ->where('id', '>', $row->id)
                ->whereIn('status', [WhatsAppMessage::STATUS_DELIVERED, WhatsAppMessage::STATUS_READ])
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

            $this->info("conv {$convId} ({$jid}) — stuck msg {$row->id} since {$row->created_at}, heal attempt " . ($attempts + 1));

            if ($dry) {
                $healed++;
                continue;
            }

            // 1. Drop the pairwise session on the engine — the resend then
            //    goes out as a fresh pkmsg the peer can always build from.
            try {
                $reset = Http::timeout(15)
                    ->withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                    ->post("{$engineUrl}/internal/sessions/{$session->session_token}/peer/reset", [
                        'jid' => $jid,
                    ]);
                Log::info("whatsapp:heal-stuck-sends peer reset conv {$convId} jid {$jid}: HTTP {$reset->status()} " . json_encode($reset->json()));
            } catch (\Throwable $e) {
                // A failed reset must not block the resend — the send path
                // re-derives sessions anyway; worst case it heals next pass.
                Log::warning("whatsapp:heal-stuck-sends peer reset failed conv {$convId}: {$e->getMessage()}");
            }

            // 2. Resend ON THE SAME ROW through the normal queued path —
            //    creating a fresh row used to orphan the engine echo (the
            //    message-sent adoption's 10-min window missed sends throttled
            //    longer than that → twin insert → the twin became the next
            //    heal candidate → hourly duplicate sends, 2026-12-11).
            //    Nulling message_id lets the new send's echo adopt THIS row;
            //    same bubble, same heal_attempts counter, no duplicates.
            $row->update([
                'status' => WhatsAppMessage::STATUS_QUEUED,
                'queued_at' => now(),
                'message_id' => null,
                'delivered_at' => null,
                'read_at' => null,
                'error_message' => null,
                'payload' => array_merge($payload, [
                    'heal_attempts' => $attempts + 1,
                    'heal_last_at' => now()->toDateTimeString(),
                ]),
            ]);

            SendWhatsAppMessageJob::dispatch($row->id);

            Log::info("whatsapp:heal-stuck-sends resent conv {$convId} jid {$jid}: row {$row->id} (attempt " . ($attempts + 1) . ')');
            $healed++;
        }

        $this->info("Done — healed {$healed}, skipped {$skipped} conv(s).");

        return self::SUCCESS;
    }
}
