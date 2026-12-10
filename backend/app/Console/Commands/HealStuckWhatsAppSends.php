<?php

namespace App\Console\Commands;

use App\Jobs\SendWhatsAppMessageJob;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use Illuminate\Console\Command;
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
            ->where('whatsapp_messages.message_type', 'text')
            ->where('whatsapp_messages.created_at', '>=', $staleCutoff)
            ->where('whatsapp_messages.created_at', '<', $cutoff)
            ->where('s.status', 'connected')
            ->whereNotNull('s.session_token')
            ->where('c.contact_jid', 'not like', '%@g.us')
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

            // 2. Resend through the normal queued path — the echo adopts this
            //    row and receipts update it like any other outgoing bubble.
            $newRow = WhatsAppMessage::create([
                'user_id' => $row->user_id,
                'sent_by_user_id' => $row->sent_by_user_id,
                'session_id' => $row->session_id,
                'conversation_id' => $row->conversation_id,
                'from' => $row->from,
                'to' => $row->to,
                'message' => $row->message,
                'message_type' => 'text',
                'direction' => 'outgoing',
                'status' => WhatsAppMessage::STATUS_QUEUED,
                'queued_at' => now(),
                'sent_at' => now(),
                'timestamp' => now(),
                'payload' => array_merge($payload, [
                    'heal_attempts' => $attempts + 1,
                    'healed_from' => $row->id,
                ]),
            ]);

            SendWhatsAppMessageJob::dispatch($newRow->id);

            // 3. The stuck row truthfully never arrived — stamp it failed so
            //    the thread shows one failed bubble + the resent live bubble.
            $row->update([
                'status' => WhatsAppMessage::STATUS_FAILED,
                'error_message' => 'لم يصل — أُعيد إرسالها تلقائيًا',
                'payload' => array_merge($payload, [
                    'heal_attempts' => $attempts + 1,
                    'heal_resent_as' => $newRow->id,
                ]),
            ]);

            Log::info("whatsapp:heal-stuck-sends resent conv {$convId} jid {$jid}: row {$row->id} -> {$newRow->id}");
            $healed++;
        }

        $this->info("Done — healed {$healed}, skipped {$skipped} conv(s).");

        return self::SUCCESS;
    }
}
