<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\Http;

class WhatsAppSession extends Model
{
    protected $table = 'whatsapp_sessions';

    protected $fillable = [
        'user_id',
        'api_key_id',
        'session_token',
        'status',
        'warmup_exempt',
        'status_privacy',
        'phone_number',
        'device_name',
        'browser',
        'os',
        'connected_at',
        'last_activity_at',
        'qr_generated_at',
        'history_sync_progress',
        'history_synced_conversations',
        'history_synced_messages',
        'history_sync_request_id',
        'history_synced_at',
        'history_sync_last_chunk_at',
    ];

    protected $casts = [
        'warmup_exempt' => 'boolean',
        'status_privacy' => 'array',
        'connected_at' => 'datetime',
        'last_activity_at' => 'datetime',
        'qr_generated_at' => 'datetime',
        'history_synced_at' => 'datetime',
        'history_sync_last_chunk_at' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function apiKeys(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(ApiKey::class);
    }

    public function conversations(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(WhatsAppConversation::class, 'session_id');
    }

    public function apiKey(): BelongsTo
    {
        return $this->belongsTo(ApiKey::class);
    }

    public function autoReply(): \Illuminate\Database\Eloquent\Relations\HasOne
    {
        return $this->hasOne(WhatsAppAutoReply::class, 'session_id');
    }

    public function scopeForToken($query, string $token)
    {
        return $query->where('session_token', $token);
    }

    protected static function booted(): void
    {
        // A deleted device must drop out of every "assigned sessions" list —
        // stale ids used to leave agents with zero allowed sessions, which
        // 403s every session-gated endpoint (avatars, media, conversations).
        static::deleted(function (WhatsAppSession $session) {
            $prune = function (&$ids) use ($session) {
                $next = array_values(array_filter(
                    $ids,
                    fn ($id) => (string) $id !== (string) $session->id
                ));
                if ($next === $ids) return false;
                $ids = $next;
                return true;
            };

            User::where('crm_parent_id', $session->user_id)
                ->whereNotNull('crm_assigned_sessions')
                ->get(['id', 'crm_assigned_sessions'])
                ->each(function (User $agent) use ($prune, $session) {
                    $assigned = $agent->crm_assigned_sessions;
                    if (!is_array($assigned)) return;
                    if ($prune($assigned)) {
                        $agent->crm_assigned_sessions = $assigned;
                        $agent->save();
                    }
                });

            CrmGroup::where('owner_id', $session->user_id)
                ->whereNotNull('session_ids')
                ->get(['id', 'session_ids'])
                ->each(function (CrmGroup $group) use ($prune) {
                    $ids = $group->session_ids;
                    if (!is_array($ids)) return;
                    if ($prune($ids)) {
                        $group->session_ids = $ids;
                        $group->save();
                    }
                });
        });
    }

    /**
     * Determine the WhatsApp node service user id that is currently live.
     *
     * Dashboard/legacy sessions live under the user_id; remote pairing sessions
     * live under the session_token. Probe both and return the connected one.
     */
    public function nodeUserId(): string
    {
        $candidates = array_values(array_filter([$this->session_token, (string) $this->user_id]));

        if (count($candidates) === 0) {
            return (string) $this->user_id;
        }

        $serviceUrl = rtrim(config('services.whatsapp.url', env('WHATSAPP_SERVICE_URL', 'http://127.0.0.1:3002')), '/');
        $apiKey = config('services.whatsapp.api_key');

        foreach ($candidates as $id) {
            try {
                $response = Http::timeout(5)
                    ->withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                    ->get("{$serviceUrl}/api/whatsapp/status/{$id}");

                if ($response->successful() && ($response->json()['status'] ?? 'disconnected') === 'connected') {
                    return $id;
                }
            } catch (\Throwable $e) {
                // Continue to the next candidate
            }
        }

        return $candidates[0];
    }
}
