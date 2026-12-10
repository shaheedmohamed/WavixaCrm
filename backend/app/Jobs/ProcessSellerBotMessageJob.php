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
    public int $timeout = 120;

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
        // same CRM account run their own auto-replies/greetings; replying
        // makes two bots ping-pong forever and risks WhatsApp spam flags.
        if (SellerBotService::isOwnDevice($session, $conversation, $settings)) {
            return;
        }

        // Staff line — owner_notify_phone only ever RECEIVES handoff pings;
        // if it texts the store the bot must not treat it as a customer.
        if (SellerBotService::isStaffNotifyPhone($settings, (string) $conversation->contact_jid)) {
            return;
        }

        // Serialize turns per conversation — two rapid customer messages must
        // not produce two interleaved AI replies (or a double order).
        $lock = Cache::lock('seller_bot_conv_' . $conversation->id, 110);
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
                ->where('created_at', '>=', now()->subMinutes(15))
                ->orderBy('id')
                ->get();

            if ($batch->isEmpty()) {
                return;
            }

            // Customer stop/resume commands — scanned on RAW text before the
            // burst-merge rewrite. Owner-initiated pauses cannot be overridden
            // by a customer saying «اشتغل/كمل» (paused_by === 'owner').
            $pausedBy = is_array($state?->memory) ? ($state->memory['paused_by'] ?? null) : null;
            if ($batch->contains(fn ($m) => SellerBotService::isCustomerResumeText((string) $m->message))
                && $conversation->ai_disabled_until
                && $pausedBy !== 'owner') {
                $conversation->update(['ai_disabled_until' => null]);
                if ($state) {
                    $mem = is_array($state->memory) ? $state->memory : [];
                    unset($mem['paused_by']);
                    $state->update(['memory' => $mem]);
                }
            }
            if ($batch->contains(fn ($m) => SellerBotService::isCustomerStopText((string) $m->message))) {
                $bot->sendOptOutAck($settings, $session, $conversation);
                $conversation->update([
                    'ai_disabled_until' => now()->addMinutes((int) ($settings->human_pause_minutes ?? 15)),
                ]);
                $stateRow = SellerBotConversation::firstOrCreate(
                    ['session_id' => $session->id, 'whatsapp_conversation_id' => $conversation->id],
                    ['user_id' => $settings->user_id, 'state' => SellerBotConversation::STATE_IDLE, 'collected' => []]
                );
                $mem = is_array($stateRow->memory) ? $stateRow->memory : [];
                $mem['paused_by'] = 'customer';
                $stateRow->update([
                    'last_incoming_id' => $batch->last()->id,
                    'memory' => $mem,
                ]);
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
                $lines = [];
                foreach ($batch as $m) {
                    $txt = trim((string) $m->message);
                    if ($txt === '') {
                        $txt = match ($m->message_type) {
                            'image' => '[صورة مرسلة]',
                            'video' => '[فيديو مرسل]',
                            'audio', 'voice', 'ptt' => '[رسالة صوتية]',
                            'document' => '[ملف مرسل]',
                            'location' => ($m->latitude !== null && $m->longitude !== null)
                                ? "[موقع على الخريطة: {$m->latitude}, {$m->longitude}]"
                                : '[موقع جغرافي]',
                            default => '',
                        };
                    }
                    if ($txt !== '') {
                        $lines[] = (count($lines) + 1) . ') ' . $txt;
                    }
                }
                if (count($lines) > 1) {
                    $anchor->message =
                        "العميل بعت " . count($lines) . " رسايل ورا بعض — دي كلها رسالة واحدة متقطعة، اقرأها كسياق واحد ورد عليها رد واحد شامل:\n"
                        . implode("\n", $lines);
                } elseif (count($lines) === 1 && trim((string) $anchor->message) === '') {
                    // Single meaningful text fragment followed by an empty sticker/media.
                    $textRow = $batch->reverse()->first(fn ($m) => trim((string) $m->message) !== '');
                    if ($textRow) {
                        $anchor->message = trim((string) $textRow->message);
                    }
                }
            }

            $bot->handleIncoming($settings, $session, $conversation, $anchor, $this->button);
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
