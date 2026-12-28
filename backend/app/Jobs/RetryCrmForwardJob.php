<?php

namespace App\Jobs;

use App\Http\Controllers\Api\CrmController;
use App\Models\User;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Throwable;

/**
 * Retries a forward whose engine call was rejected BEFORE the send started
 * (HTTP 409 SESSION_NOT_CONNECTED) once the socket finishes reconnecting.
 * The retry goes through CrmController::forwardToConversation, so it reuses
 * the exact same whatsapp_messages row and fwd_* idempotency key — this job
 * must never become a second-stanza factory. Ambiguous/time-out rows are not
 * retried here.
 */
class RetryCrmForwardJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    // Retry chaining is explicit in the forward row payload. Never let the
    // queue worker itself re-run this job: an uncontrolled worker retry would
    // make the retry budget meaningless (the same idempotency key still
    // protects the wire, but the row would spin noisily).
    public int $tries = 1;
    public int $timeout = 100;

    public function __construct(
        public int $forwardRowId,
        public int $sourceMessageId,
        public int $conversationId,
        public int $senderId,
        public ?string $clientRef = null,
    ) {
    }

    public static function scheduledCacheKey(int $forwardRowId): string
    {
        return 'crm_forward_retry_scheduled_' . $forwardRowId;
    }

    public function handle(): void
    {
        Cache::forget(self::scheduledCacheKey($this->forwardRowId));

        try {
            $row = WhatsAppMessage::find($this->forwardRowId);
            $source = WhatsAppMessage::find($this->sourceMessageId);
            $conversation = WhatsAppConversation::find($this->conversationId);
            $sender = User::find($this->senderId);

            if (!$row || !$source || !$conversation || !$sender) {
                return;
            }
            if ($row->origin !== WhatsAppMessage::ORIGIN_CRM_FORWARD) {
                return;
            }
            if (in_array($row->status, [
                WhatsAppMessage::STATUS_SENT,
                WhatsAppMessage::STATUS_DELIVERED,
                WhatsAppMessage::STATUS_READ,
                WhatsAppMessage::STATUS_AMBIGUOUS,
            ], true)) {
                return;
            }

            app(CrmController::class)->forwardToConversation(
                $source,
                $conversation,
                $sender,
                $this->clientRef,
            );
        } catch (Throwable $e) {
            // The controller preflight can refuse before reaching the engine
            // while the socket is still CONNECTING/RECONNECTING. That refusal
            // happens before row creation inside this pass, so continue the
            // same capped chain from here; engine-level 409s are already
            // chained inside forwardToConversation itself.
            if (isset($row, $source, $conversation, $sender) && $row instanceof WhatsAppMessage) {
                $msg = $e->getMessage();
                $sessionStillDown = str_contains($msg, 'الجهاز غير متصل')
                    || str_starts_with($msg, 'Session is not connected to WhatsApp');
                if ($sessionStillDown) {
                    $scheduled = app(CrmController::class)->scheduleForwardRetry(
                        $source,
                        $conversation,
                        $sender,
                        $this->clientRef,
                        $row,
                    );
                    if ($scheduled) {
                        $row->update([
                            'status' => WhatsAppMessage::STATUS_RETRYING,
                            'error_message' => null,
                            'failed_at' => null,
                        ]);
                    } else {
                        $row->update([
                            'status' => WhatsAppMessage::STATUS_FAILED,
                            'failed_at' => now(),
                            'error_message' => 'الجهاز فضل غير متصل بعد عدة محاولات — اضغط إعادة الإرسال',
                        ]);
                        app(\App\Services\WhatsAppEngineReconciler::class)->syncConversationAndBroadcast($row);
                    }
                }
            }
            // forwardToConversation has already written the truthful row state
            // for normal send failures. Swallow here on purpose: a queue-level
            // retry would bypass the capped, pre-send-only retry chain.
            Log::warning("CRM forward retry row {$this->forwardRowId} stopped: " . $e->getMessage());
        }
    }
}
