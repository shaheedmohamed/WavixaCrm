<?php

namespace App\Jobs;

use App\Models\SellerBotConversation;
use App\Models\SellerBotSetting;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use App\Services\SellerBot\SellerBotService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Throwable;

class ProcessSellerBotMessageJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;
    public int $backoff = 5;

    public function __construct(
        public int $incomingMessageId,
        public ?array $button = null,
    ) {
    }

    public function handle(SellerBotService $bot): void
    {
        $incoming = WhatsAppMessage::find($this->incomingMessageId);
        if (!$incoming || !$incoming->conversation_id) {
            return;
        }

        $conversation = WhatsAppConversation::find($incoming->conversation_id);
        $session = $incoming->session_id ? WhatsAppSession::find($incoming->session_id) : null;

        if (!$conversation || !$session) {
            return;
        }

        $settings = SellerBotSetting::where('session_id', $session->id)
            ->where('is_enabled', true)
            ->first();

        if (!$settings) {
            return;
        }

        // Own-device guard — never sell to ourselves. Other numbers on the
        // same CRM account (a second store line, the pharmacy line) run their
        // own auto-replies/greetings; replying makes two bots ping-pong
        // forever and the sustained 1:1 traffic reads as spam to WhatsApp.
        if (SellerBotService::isOwnDevice($session, $conversation, $settings)) {
            return;
        }

        // Serialize turns per conversation — two rapid customer messages must
        // not produce two interleaved AI replies (or a double order).
        $lock = Cache::lock('seller_bot_conv_' . $conversation->id, 90);
        if (!$lock->get()) {
            $this->release(8);
            return;
        }

        try {
            // Burst merge: the dispatch delayed this job a few seconds, so
            // every fragment the customer fired in that window is now one
            // batch. The cursor on the bot state makes the burst idempotent —
            // the NEXT queued debounced job for the same burst finds nothing.
            $state = SellerBotConversation::where('whatsapp_conversation_id', $conversation->id)->first();
            $cursor = (int) ($state?->last_incoming_id ?? 0);
            $batch = WhatsAppMessage::where('conversation_id', $conversation->id)
                ->where('direction', 'incoming')
                ->where('id', '>', $cursor)
                ->where('created_at', '>=', now()->subMinutes(6))
                ->orderBy('id')
                ->get();

            if ($batch->isEmpty()) {
                return;
            }

            // Customer stop/resume commands — scanned on RAW text before the
            // burst-merge rewrite. «stop/يوقف/بلاش» from the customer pauses
            // this chat (opt-out honored); «اشتغل/resume» clears it and the
            // turn proceeds normally.
            if ($batch->contains(fn ($m) => SellerBotService::isBotResumeText((string) $m->message))
                && $conversation->ai_disabled_until) {
                $conversation->update(['ai_disabled_until' => null]);
            }
            if ($batch->contains(fn ($m) => SellerBotService::isBotStopText((string) $m->message))) {
                // Ack first (sendText suppresses once the pause is set), then
                // park the chat, then mark the whole burst handled.
                $bot->sendOptOutAck($settings, $session, $conversation);
                $conversation->update([
                    'ai_disabled_until' => now()->addMinutes((int) ($settings->human_pause_minutes ?? 15)),
                ]);
                SellerBotConversation::where('whatsapp_conversation_id', $conversation->id)
                    ->update(['last_incoming_id' => $batch->last()->id]);
                return;
            }

            $anchor = $batch->last();
            // CTWA context usually rides the FIRST burst message — carry it
            // to the anchor so the merged turn still resolves the ad product.
            if (!is_array($anchor->payload['ad'] ?? null)) {
                $withAd = $batch->first(fn ($m) => is_array($m->payload['ad'] ?? null));
                if ($withAd) {
                    $payload = is_array($anchor->payload) ? $anchor->payload : [];
                    $payload['ad'] = $withAd->payload['ad'];
                    $anchor->payload = $payload;
                }
            }
            if (!$this->button) {
                // A late row can still carry a tap — honor the latest one.
                $withButton = $batch->reverse()->first(
                    fn ($m) => is_array($m->payload['button'] ?? null)
                );
                if ($withButton) {
                    $this->button = $withButton->payload['button'];
                }
            }

            if ($batch->count() > 1 && !$this->button) {
                $lines = $batch->map(
                    fn ($m, $i) => ($i + 1) . ') ' . trim((string) $m->message)
                )->implode("\n");
                $anchor->message =
                    "العميل بعت {$batch->count()} رسايل ورا بعض — دي كلها رسالة واحدة متقطعة، اقرأها كسياق واحد ورد عليها رد واحد شامل:\n{$lines}";
            }

            $bot->handleIncoming($settings, $session, $conversation, $anchor, $this->button);
            // Re-fetch — handleIncoming firstOrCreates the state on a new
            // chat, so the pre-turn lookup above can come back null.
            SellerBotConversation::where('whatsapp_conversation_id', $conversation->id)
                ->update(['last_incoming_id' => $anchor->id]);
        } catch (Throwable $e) {
            Log::error("SellerBot failed for conversation {$conversation->id}: " . $e->getMessage());
            throw $e;
        } finally {
            $lock->release();
        }
    }
}
