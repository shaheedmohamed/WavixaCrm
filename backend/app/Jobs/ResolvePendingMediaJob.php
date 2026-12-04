<?php

namespace App\Jobs;

use App\Events\CrmRealtimeEvent;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Heal media rows that landed with `media_meta` (mediaKey + CDN coords) but
 * no `media_url`. Happens when: the engine's receive-time download failed or
 * never ran (history-synced rows never auto-download; forwarded-media stanzas
 * can also arrive before the CDN copy is readable). The app renders these as
 * blank bubbles until the lazy /crm/media/{id} resolver is hit — this job
 * pre-heals them so the image is already local when the user looks.
 *
 * Two modes:
 *  - forRow($id): fetch the row's meta, ask the engine to download+decrypt,
 *    patch media_url on success.
 *  - forMissingMessage($messageId, $mediaUrl, $sessionId): the engine already
 *    downloaded the file and notified whatsapp/message-media, but the row did
 *    not exist yet (webhook raced the insert) — re-apply that URL once the row
 *    shows up.
 *
 * Failures bump media_meta.failCount; after MAX_ATTEMPTS the row is left for
 * the manual lazy path (media genuinely expired on WhatsApp's CDN can only be
 * recovered by a device-side media re-upload request).
 */
class ResolvePendingMediaJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 4;
    public int $timeout = 90;

    private const MAX_ATTEMPTS = 4;
    private const MEDIA_TYPES = ['image', 'video', 'audio', 'voice', 'document', 'sticker'];

    public function __construct(
        private ?int $rowId = null,
        private ?string $messageId = null,
        private ?string $preFetchedUrl = null,
        private ?int $sessionId = null,
    ) {
        $this->onQueue('default');
    }

    public static function forRow(int $rowId): self
    {
        return new self(rowId: $rowId);
    }

    public static function forMissingMessage(string $messageId, string $mediaUrl, ?int $sessionId): self
    {
        return new self(messageId: $messageId, preFetchedUrl: $mediaUrl, sessionId: $sessionId);
    }

    public function backoff(): array
    {
        return [30, 120, 600];
    }

    /** True when a stored row still needs a media download. */
    public static function needsResolve(WhatsAppMessage $m): bool
    {
        if ($m->media_url || !in_array($m->message_type, self::MEDIA_TYPES, true)) {
            return false;
        }
        $meta = $m->media_meta;
        if (!is_array($meta) || empty($meta['mediaKey'])) {
            return false;
        }
        if (empty($meta['directPath']) && empty($meta['url'])) {
            return false;
        }
        return (int) ($meta['failCount'] ?? 0) < self::MAX_ATTEMPTS;
    }

    public function handle(): void
    {
        if ($this->preFetchedUrl) {
            $this->applyUrlToMessage();
            return;
        }

        $message = WhatsAppMessage::find($this->rowId);
        if (!$message || !self::needsResolve($message)) {
            return;
        }

        $meta = $message->media_meta;
        try {
            $res = Http::withHeaders([
                'Authorization' => 'Bearer ' . config('services.whatsapp.api_key', 'wavixa-local-api-key-2026'),
            ])
                ->timeout(60)
                ->post(rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/') . '/internal/media/download', [
                    'mediaKey' => $meta['mediaKey'],
                    'directPath' => $meta['directPath'] ?? null,
                    'url' => $meta['url'] ?? null,
                    'type' => $meta['type'] ?? 'document',
                    'mimetype' => $meta['mimetype'] ?? null,
                ]);
            $mediaUrl = $res->json('mediaUrl');
        } catch (\Throwable $e) {
            $mediaUrl = null;
            Log::info("ResolvePendingMediaJob engine error for message {$message->id}: " . $e->getMessage());
        }

        if ($mediaUrl) {
            $meta['failCount'] = 0;
            $message->update(['media_url' => $mediaUrl, 'media_meta' => $meta]);
            $this->broadcast($message);
            return;
        }

        $meta['failCount'] = (int) ($meta['failCount'] ?? 0) + 1;
        $message->update(['media_meta' => $meta]);

        if ($meta['failCount'] < self::MAX_ATTEMPTS) {
            $this->release($this->backoff()[$this->attempts() - 1] ?? 600);
        }
    }

    private function applyUrlToMessage(): void
    {
        $query = WhatsAppMessage::where('message_id', $this->messageId);
        if ($this->sessionId && ($session = WhatsAppSession::find($this->sessionId))) {
            // Same account scope as WhatsAppWebhookController::scopeToAccount —
            // sibling sessions bound to one phone number + legacy NULL rows.
            $ids = [$session->id];
            if ($session->phone_number) {
                $ids = array_merge($ids, WhatsAppSession::where('user_id', $session->user_id)
                    ->where('phone_number', $session->phone_number)
                    ->pluck('id')->all());
            }
            $query->where(function ($q) use ($ids) {
                $q->whereIn('session_id', array_values(array_unique($ids)))
                  ->orWhereNull('session_id');
            });
        }
        $message = $query->first() ?? WhatsAppMessage::where('message_id', $this->messageId)->first();
        if (!$message) {
            // Row still missing — give the insert path a few more chances.
            if ($this->attempts() < $this->tries) {
                $this->release($this->backoff()[$this->attempts() - 1] ?? 600);
            }
            return;
        }
        if ($message->media_url !== $this->preFetchedUrl) {
            $message->update(['media_url' => $this->preFetchedUrl]);
            $this->broadcast($message);
        }
    }

    private function broadcast(WhatsAppMessage $message): void
    {
        try {
            event(new CrmRealtimeEvent($message->user_id, 'message.media', [
                'conversation_id' => $message->conversation_id,
                'message_id' => $message->id,
                'media_url' => $message->media_url,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (message.media) failed: ' . $e->getMessage());
        }
    }
}
