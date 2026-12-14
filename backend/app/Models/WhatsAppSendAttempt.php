<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\Log;

class WhatsAppSendAttempt extends Model
{
    protected $table = 'whatsapp_send_attempts';

    protected $fillable = [
        'whatsapp_message_id',
        'attempt_no',
        'channel',
        'idempotency_key',
        'status',
        'http_status',
        'error_code',
        'error_message',
        'external_message_id',
        'started_at',
        'finished_at',
    ];

    protected $casts = [
        'started_at' => 'datetime',
        'finished_at' => 'datetime',
    ];

    public function message(): BelongsTo
    {
        return $this->belongsTo(WhatsAppMessage::class, 'whatsapp_message_id');
    }

    public static function start(int $messageId, string $channel, ?string $idempotencyKey = null): ?self
    {
        try {
            $nextNo = (int) self::where('whatsapp_message_id', $messageId)->max('attempt_no') + 1;
            return self::create([
                'whatsapp_message_id' => $messageId,
                'attempt_no' => $nextNo,
                'channel' => $channel,
                'idempotency_key' => $idempotencyKey,
                'status' => 'started',
                'started_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::debug('WhatsAppSendAttempt::start failed: ' . $e->getMessage());
            return null;
        }
    }

    public function finish(string $status, array $extra = []): void
    {
        try {
            $this->update(array_merge([
                'status' => $status,
                'finished_at' => now(),
            ], $extra));
        } catch (\Throwable $e) {
            Log::debug('WhatsAppSendAttempt::finish failed: ' . $e->getMessage());
        }
    }
}
