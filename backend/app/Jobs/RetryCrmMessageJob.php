<?php

namespace App\Jobs;

use App\Http\Controllers\Api\CrmController;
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
 * Retries a human CRM send that the engine rejected BEFORE dispatching it —
 * the session was reconnecting, or the recipient's device list came back
 * empty on a healthy socket. The retry re-enters
 * CrmController::performStoredMessageRetry, which reuses the exact same
 * whatsapp_messages row and idempotency key, so a retry can never mint a
 * second stanza for a message that already went out. Post-write drops are
 * ambiguous and are NOT retried here.
 */
class RetryCrmMessageJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    // Retry chaining is explicit in the row payload. Never let the queue
    // worker itself re-run this job: the cap would stop meaning anything.
    public int $tries = 1;
    public int $timeout = 120;

    public function __construct(public int $messageRowId)
    {
    }

    public static function scheduledCacheKey(int $messageRowId): string
    {
        return 'crm_message_retry_scheduled_' . $messageRowId;
    }

    public function handle(): void
    {
        Cache::forget(self::scheduledCacheKey($this->messageRowId));

        $row = WhatsAppMessage::find($this->messageRowId);
        if (!$row || $row->origin !== WhatsAppMessage::ORIGIN_CRM_HUMAN) {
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

        try {
            $result = app(CrmController::class)->performStoredMessageRetry($row, true);
            if (($result['body']['success'] ?? false) !== true) {
                $fresh = $row->fresh();
                if ($fresh && $fresh->status === WhatsAppMessage::STATUS_RETRYING) {
                    // The retry chain continues on its own; nothing to do.
                    return;
                }
                Log::warning("CRM message retry row {$this->messageRowId} refused: " . json_encode($result['body'], JSON_UNESCAPED_UNICODE));
            }
        } catch (Throwable $e) {
            Log::warning("CRM message retry row {$this->messageRowId} stopped: " . $e->getMessage());
        }
    }
}
