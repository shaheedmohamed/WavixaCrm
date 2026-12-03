<?php

namespace App\Jobs;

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

        // Serialize turns per conversation — two rapid customer messages must
        // not produce two interleaved AI replies (or a double order).
        $lock = Cache::lock('seller_bot_conv_' . $conversation->id, 90);
        if (!$lock->get()) {
            $this->release(8);
            return;
        }

        try {
            $bot->handleIncoming($settings, $session, $conversation, $incoming, $this->button);
        } catch (Throwable $e) {
            Log::error("SellerBot failed for conversation {$conversation->id}: " . $e->getMessage());
            throw $e;
        } finally {
            $lock->release();
        }
    }
}
