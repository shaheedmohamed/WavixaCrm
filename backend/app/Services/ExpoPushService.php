<?php

namespace App\Services;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Direct FCM HTTP v1 push sender — no Expo relay. The mobile app registers
 * its native FCM token via POST /api/crm/push-token; tokens land on
 * users.expo_push_tokens as JSON {token, platform, device_name}.
 * OAuth: sign a JWT with the service-account RSA key → swap for an access
 * token at googleapis → POST messages:send.
 */
class ExpoPushService
{
    private const SA_PATH = 'firebase/service-account.json';

    public static function notifyIncoming(int $userId, string $title, string $body, array $data = []): void
    {
        try {
            $originalBody = $body;
            $user = \App\Models\User::find($userId);
            $tokenRows = collect($user?->expo_push_tokens ?? [])
                ->filter(fn ($t) => ! empty($t['token'] ?? null))
                ->unique('token')->values();
            if ($tokenRows->isEmpty()) return;

            $accessToken = self::accessToken();
            if (!$accessToken) return;

            $sa = self::serviceAccount();
            $projectId = $sa['project_id'];

            // WhatsApp-style bundling: every message of one conversation
            // carries the same notification tag + collapse key, so Android
            // keeps a single tray entry per chat that updates in place. The
            // recent lines accumulate here so the updated notification shows
            // the whole unread burst, expanded.
            $convId = (int) ($data['conversation_id'] ?? 0);

            // Silent high-priority sync push. The visible hybrid push below
            // cannot wake JS when the process is dead (FCM delivers its
            // `notification` copy straight to the tray), so Android also gets
            // this data-only sibling. It runs BEFORE the mute gate on purpose:
            // muting silences alerts, never message reception — WhatsApp still
            // has the rows downloaded when a muted chat is opened. New builds
            // use it to pull the room tail into SQLite before the user taps;
            // older builds simply ignore the unknown msg.sync type.
            $pushType = (string) ($data['type'] ?? 'msg.incoming');
            if ($pushType === 'msg.incoming' && $convId > 0) {
                foreach ($tokenRows as $row) {
                    $platform = strtolower((string) ($row['platform'] ?? 'android'));
                    if ($platform !== 'android') continue;
                    $token = $row['token'];
                    $syncMessage = [
                        'token' => $token,
                        'android' => [
                            'collapse_key' => 'sync_conv_' . $convId,
                            'priority' => 'HIGH',
                            'direct_boot_ok' => true,
                        ],
                        'data' => array_map('strval', array_filter([
                            'type' => 'msg.sync',
                            'conversation_id' => (string) $convId,
                            'chat_jid' => (string) ($data['chat_jid'] ?? ''),
                            'message_row_id' => (string) ($data['message_row_id'] ?? ''),
                            'user_id' => (string) $userId,
                        ], fn ($v) => $v !== '')),
                    ];
                    try {
                        $syncRes = Http::timeout(10)
                            ->withToken($accessToken)
                            ->post("https://fcm.googleapis.com/v1/projects/{$projectId}/messages:send", [
                                'message' => $syncMessage,
                            ]);
                        if ($syncRes->status() === 404) {
                            self::dropToken($user, $token);
                        } elseif (!$syncRes->successful()) {
                            Log::warning('FCM msg.sync push rejected', [
                                'user' => $userId,
                                'status' => $syncRes->status(),
                                'error' => $syncRes->json('error.message'),
                            ]);
                        }
                    } catch (\Throwable $e) {
                        Log::warning('FCM msg.sync push send error: ' . $e->getMessage(), ['user' => $userId]);
                    }
                }
            }

            // Muted chat = total silence for THIS user — every push type
            // (incoming msg, missed call, …). Caller-side filters exist too;
            // this is the last line so no caller can forget. The match is by
            // contact_jid, not row id: the same chat can exist as several
            // rows (session/LID twins) and muting one must silence them all.
            if ($convId > 0) {
                try {
                    $jid = \DB::table('whatsapp_conversations')->where('id', $convId)->value('contact_jid');
                    if ($jid && \DB::table('crm_conversation_mutes as m')
                        ->join('whatsapp_conversations as mc', 'mc.id', '=', 'm.conversation_id')
                        ->where('mc.contact_jid', $jid)
                        ->where('m.user_id', $userId)
                        ->where(fn ($q) => $q->whereNull('m.muted_until')->orWhere('m.muted_until', '>', now()))
                        ->exists()) {
                        return;
                    }
                } catch (\Throwable $e) {
                    // Missing table on a sibling backend must not mute pushes.
                }
            }
            $data['user_id'] = (string) $userId;
            $data['conversation_title'] ??= $title;
            $data['latest_body'] ??= mb_substr($originalBody, 0, 240);
            $tag = null;
            $count = 1;
            if ($convId > 0) {
                $tag = 'conv_' . $convId;
                try {
                    $key = self::bufferKey($userId, $convId);
                    $nowMs = (int) floor(microtime(true) * 1000);
                    $entries = [];
                    foreach (Cache::get($key, []) as $line) {
                        if (is_array($line) && isset($line['t'])) {
                            $entries[] = [
                                't' => mb_substr((string) $line['t'], 0, 180),
                                's' => mb_substr((string) ($line['s'] ?? ''), 0, 60),
                                'j' => (string) ($line['j'] ?? ''),
                                'sid' => (string) ($line['sid'] ?? ''),
                                'ts' => (int) ($line['ts'] ?? $nowMs),
                                'id' => (string) ($line['id'] ?? ''),
                            ];
                        } elseif (is_string($line) && $line !== '') {
                            $legacyText = mb_substr($line, 0, 180);
                            $legacySender = '';
                            if (($data['is_group'] ?? '') && preg_match('/^([^:\n]{1,80}):\s+(.+)$/u', $legacyText, $legacyMatch)) {
                                $legacySender = trim($legacyMatch[1]);
                                $legacyText = $legacyMatch[2];
                            }
                            $entries[] = ['t' => $legacyText, 's' => mb_substr($legacySender, 0, 60), 'j' => '', 'sid' => '', 'ts' => $nowMs, 'id' => ''];
                        }
                    }

                    $senderName = trim((string) ($data['sender_name'] ?? ''));
                    $entryText = $body;
                    if ($senderName !== '' && str_starts_with($entryText, $senderName . ': ')) {
                        $entryText = mb_substr($entryText, mb_strlen($senderName) + 2);
                    }
                    $rowId = (string) ($data['message_row_id'] ?? '');
                    $duplicate = false;
                    foreach ($entries as $entry) {
                        if ($rowId !== '' && ($entry['id'] ?? '') === $rowId) {
                            $duplicate = true;
                            break;
                        }
                        if ($rowId === '' && ($entry['t'] ?? '') === $entryText && ($entry['s'] ?? '') === $senderName && $nowMs - (int) ($entry['ts'] ?? 0) < 1500) {
                            $duplicate = true;
                            break;
                        }
                    }
                    if (!$duplicate) {
                        $entries[] = [
                            't' => mb_substr($entryText, 0, 180),
                            's' => mb_substr($senderName, 0, 60),
                            'j' => (string) ($data['sender_jid'] ?? ''),
                            'sid' => (string) ($data['session_id'] ?? ''),
                            'ts' => (int) ($data['message_ts'] ?? $nowMs),
                            'id' => $rowId,
                        ];
                    }
                    $entries = array_slice($entries, -6);
                    Cache::put($key, $entries, now()->addMinutes(30));
                    $count = count($entries);
                    $formatBufferedBody = fn ($list) => implode("\n", array_map(
                        fn ($entry) => (($entry['s'] ?? '') !== '' ? $entry['s'] . ': ' : '') . ($entry['t'] ?? ''),
                        $list
                    ));
                    $body = $formatBufferedBody($entries);
                    while (strlen($body) > 1200 && count($entries) > 1) {
                        array_shift($entries);
                        $body = $formatBufferedBody($entries);
                    }

                    $messagesJson = '[]';
                    foreach ([110, 80, 55] as $maxLen) {
                        $wireEntries = array_map(function ($entry) use ($maxLen) {
                            return array_filter([
                                't' => mb_substr((string) ($entry['t'] ?? ''), 0, $maxLen),
                                's' => mb_substr((string) ($entry['s'] ?? ''), 0, 60),
                                'j' => (string) ($entry['j'] ?? ''),
                                'sid' => (string) ($entry['sid'] ?? ''),
                                'ts' => (int) ($entry['ts'] ?? 0),
                                'id' => (string) ($entry['id'] ?? ''),
                            ], fn ($value) => $value !== '' && $value !== null);
                        }, $entries);
                        $messagesJson = json_encode(array_values($wireEntries), JSON_UNESCAPED_UNICODE) ?: '[]';
                        if (strlen($messagesJson) <= 1500) break;
                    }
                    while (strlen($messagesJson) > 1500 && count($wireEntries) > 1) {
                        array_shift($wireEntries);
                        $messagesJson = json_encode(array_values($wireEntries), JSON_UNESCAPED_UNICODE) ?: '[]';
                    }
                    $data['messages_json'] = $messagesJson;
                    if ($count > 1) {
                        $title = "{$title} ({$count})";
                    }
                } catch (\Throwable $e) {
                    // The cache table deadlocks under webhook bursts — the
                    // tray ping matters more than the expanded line list,
                    // so a buffer failure must never skip the send itself.
                }
            }

            foreach ($tokenRows as $row) {
                $token = $row['token'];

                // Rich-render builds (vc >= 53) get DATA-ONLY pushes. This is
                // THE linchpin of actionable notifications: a hybrid
                // `notification`+`data` message is delivered by FCM straight
                // to the tray when the app is backgrounded/killed and the
                // data half only arrives on tap — the headless task NEVER
                // runs, so the rich card (avatar/رد/مقروء/كتم) can never
                // render. High-priority data-only wakes the process even
                // when killed — the same high-priority data channel WhatsApp
                // itself relies on. Older builds keep the hybrid: a plain OS
                // card beats silence.
                $vc = (int) ($row['version_code'] ?? 0);
                $richCapable = $vc >= 53;
                $msg = [
                    'token' => $token,
                ];
                if (!$richCapable) {
                    $msg['notification'] = [
                        'title' => $title,
                        'body' => mb_substr($body, 0, 500),
                    ];
                }
                // android.notification is the android-specific notification
                // payload — its presence alone makes FCM treat the push as a
                // notification message (tray-direct, headless never runs),
                // so rich-capable builds must not carry it either.
                $androidBlock = [
                    'collapse_key' => $tag,
                    'priority' => 'HIGH',
                    'direct_boot_ok' => true,
                ];
                if (!$richCapable) {
                    $androidBlock['notification'] = array_filter([
                        'tag' => $tag,
                        // Channel sound is immutable once created —
                        // v4 carries no custom sound (system default
                        // tone). Must match CHANNEL_ID in the app's
                        // services/notifications.ts.
                        'channel_id' => 'wavixa_messages_v4',
                        'notification_priority' => 'PRIORITY_HIGH',
                        'notification_count' => $count,
                        'default_vibrate_timings' => true,
                        'default_light_settings' => true,
                    ], fn ($v) => $v !== null);
                }
                $wireData = array_merge([
                    'type' => 'msg.incoming',
                    'conversation_id' => (string) ($data['conversation_id'] ?? ''),
                    'user_id' => (string) $userId,
                    'title' => $title,
                    'body' => $body,
                    'tag' => (string) ($tag ?? ''),
                    'count' => (string) $count,
                ], $data);
                if (!$richCapable) {
                    foreach (['messages_json', 'conversation_title', 'latest_body', 'sender_jid', 'session_id', 'message_ts', 'reactor_name'] as $richOnlyKey) {
                        unset($wireData[$richOnlyKey]);
                    }
                } else {
                    $wireData['body'] = mb_strcut((string) ($wireData['body'] ?? ''), 0, 350, 'UTF-8');
                    $wireData['latest_body'] = mb_strcut((string) ($wireData['latest_body'] ?? ''), 0, 320, 'UTF-8');
                }
                $msg = array_merge($msg, [
                    'android' => array_filter($androidBlock, fn ($v) => $v !== null),
                    'apns' => [
                        'payload' => [
                            'aps' => ['sound' => 'default'],
                        ],
                    ],
                    'data' => array_map('strval', $wireData),
                ]);

                try {
                    $res = Http::timeout(10)
                        ->withToken($accessToken)
                        ->post("https://fcm.googleapis.com/v1/projects/{$projectId}/messages:send", [
                            'message' => $msg,
                        ]);

                    // Prune dead tokens — FCM 404 = the install is gone;
                    // without this the list grows forever and burns a send
                    // per message.
                    if ($res->status() === 404) {
                        self::dropToken($user, $token);
                    } elseif (!$res->successful()) {
                        Log::warning('FCM msg push rejected', [
                            'user' => $userId,
                            'status' => $res->status(),
                            'error' => $res->json('error.message'),
                        ]);
                    }
                } catch (\Throwable $e) {
                    // One device's transport error must not abort the rest.
                    Log::warning('FCM msg push send error: ' . $e->getMessage(), ['user' => $userId]);
                }
            }
        } catch (\Throwable $e) {
            Log::warning('FCM send failed: ' . $e->getMessage());
        }
    }

    /**
     * High-priority FCM data push — wakes the app process even when killed so
     * it can render its own UI (incoming-call full-screen, call cancellation).
     * Pass $osNotification {title, body, tag, channel_id} for pushes that must
     * still show a tray entry when the headless task can't wake (OEM battery
     * killers): the OS posts it directly, and the headless task swaps it for
     * the rich card by tag when it does run.
     */
    public static function sendDataPush(int $userId, array $data, ?array $osNotification = null): void
    {
        try {
            $user = \App\Models\User::find($userId);
            $tokens = collect($user?->expo_push_tokens ?? [])
                ->pluck('token')->filter()->unique()->values();
            if ($tokens->isEmpty()) return;

            $accessToken = self::accessToken();
            if (!$accessToken) return;

            $sa = self::serviceAccount();
            $projectId = $sa['project_id'];
            $data['user_id'] = (string) $userId;

            foreach ($tokens as $token) {
                $message = [
                    'token' => $token,
                    'android' => array_filter([
                        'priority' => 'HIGH',
                        'direct_boot_ok' => true,
                        'collapse_key' => $osNotification['tag'] ?? null,
                        'notification' => $osNotification ? array_filter([
                            'tag' => $osNotification['tag'] ?? null,
                            'channel_id' => $osNotification['channel_id'] ?? null,
                            'notification_priority' => 'PRIORITY_HIGH',
                            'default_vibrate_timings' => true,
                        ], fn ($v) => $v !== null) : null,
                    ], fn ($v) => $v !== null),
                    'data' => array_map('strval', array_filter(
                        $data,
                        fn ($v) => $v !== null && $v !== ''
                    )),
                ];
                if ($osNotification) {
                    $message['notification'] = [
                        'title' => (string) ($osNotification['title'] ?? ''),
                        'body' => mb_substr((string) ($osNotification['body'] ?? ''), 0, 500),
                    ];
                }

                $res = Http::timeout(10)
                    ->withToken($accessToken)
                    ->post("https://fcm.googleapis.com/v1/projects/{$projectId}/messages:send", [
                        'message' => $message,
                    ]);
                if ($res->status() === 404) {
                    self::dropToken($user, $token);
                } elseif (!$res->successful()) {
                    Log::warning('FCM data push rejected', [
                        'user' => $userId,
                        'type' => $data['type'] ?? '?',
                        'status' => $res->status(),
                        'error' => $res->json('error.message'),
                    ]);
                }
            }
        } catch (\Throwable $e) {
            Log::warning('FCM data push failed: ' . $e->getMessage());
        }
    }

    /**
     * "New APK published" tray push — one per signed-in device. Tapping it
     * launches the app where UpdateGate walls it. Returns pushes sent.
     */
    public static function notifyAppUpdate(array $payload): int
    {
        $sent = 0;
        try {
            $accessToken = self::accessToken();
            if (!$accessToken) return 0;
            $sa = self::serviceAccount();
            $projectId = $sa['project_id'];

            $title = 'تحديث جديد للتطبيق';
            $body = 'الإصدار ' . ($payload['version_name'] ?? '')
                . ' متاح الآن — اضغط للتحديث'
                . (!empty($payload['notes']) ? ' • ' . $payload['notes'] : '');
            $data = array_map('strval', [
                'type' => 'app.update',
                'latest_version_code' => $payload['version_code'] ?? '',
                'latest_version_name' => $payload['version_name'] ?? '',
                'apk_url' => $payload['apk_url'] ?? '',
                'mandatory' => !empty($payload['mandatory']) ? '1' : '0',
            ]);

            $users = \App\Models\User::whereNotNull('expo_push_tokens')->get(['id', 'expo_push_tokens']);
            foreach ($users as $user) {
                $tokens = collect($user->expo_push_tokens ?? [])
                    ->pluck('token')->filter()->unique();
                foreach ($tokens as $token) {
                    $res = Http::timeout(10)
                        ->withToken($accessToken)
                        ->post("https://fcm.googleapis.com/v1/projects/{$projectId}/messages:send", [
                            'message' => [
                                'token' => $token,
                                'notification' => [
                                    'title' => $title,
                                    'body' => mb_substr($body, 0, 300),
                                ],
                                'android' => [
                                    'priority' => 'HIGH',
                                    'direct_boot_ok' => true,
                                    'collapse_key' => 'app_update',
                                    'notification' => [
                                        'tag' => 'app_update',
                                        // Reuse the always-created messages
                                        // channel so the tray entry inherits
                                        // the phone's default tone.
                                        'channel_id' => 'wavixa_messages_v4',
                                        'notification_priority' => 'PRIORITY_HIGH',
                                    ],
                                ],
                                'data' => array_merge($data, ['user_id' => (string) $user->id]),
                            ],
                        ]);
                    if ($res->successful()) $sent++;
                    elseif ($res->status() === 404) self::dropToken($user, $token);
                    else Log::warning('FCM app.update push rejected', [
                        'user' => $user->id,
                        'status' => $res->status(),
                        'error' => $res->json('error.message'),
                    ]);
                }
            }
        } catch (\Throwable $e) {
            Log::warning('FCM app.update push failed: ' . $e->getMessage());
        }
        return $sent;
    }

    /**
     * Drop the buffered lines once the conversation is read — the next push
     * starts a fresh burst instead of re-listing stale messages.
     */
    public static function clearConversation(int $userId, int $conversationId): void
    {
        try {
            Cache::forget(self::bufferKey($userId, $conversationId));
        } catch (\Throwable $e) {
            // Buffer cleanup must never break a request.
        }
    }

    private static function bufferKey(int $userId, int $conversationId): string
    {
        return "push_msgs_{$userId}_{$conversationId}";
    }

    /** Remove an FCM-dead token from the user's registered devices — FCM
     *  answers 404 for uninstalled/stale tokens. */
    private static function dropToken(\App\Models\User $user, string $token): void
    {
        try {
            $user->expo_push_tokens = collect($user->expo_push_tokens ?? [])
                ->reject(fn ($t) => ($t['token'] ?? null) === $token)
                ->values()->all();
            $user->save();
            Log::info('FCM dead token pruned', ['user' => $user->id, 'tail' => substr($token, -6)]);
        } catch (\Throwable $e) {
            Log::warning('FCM token prune failed: ' . $e->getMessage());
        }
    }

    private static function serviceAccount(): ?array
    {
        $path = storage_path('app/' . self::SA_PATH);
        if (!is_file($path)) {
            Log::warning('FCM service account file missing: ' . $path);
            return null;
        }
        return json_decode(file_get_contents($path), true);
    }

    /** Service-account JWT → Google OAuth2 access token (cached ~50 min). */
    private static function accessToken(): ?string
    {
        return Cache::remember('fcm_oauth_token', 3000, function () {
            $sa = self::serviceAccount();
            if (!$sa || empty($sa['private_key']) || empty($sa['client_email'])) return null;

            $now = time();
            $jwt = self::b64(json_encode(['alg' => 'RS256', 'typ' => 'JWT']))
                . '.' . self::b64(json_encode([
                    'iss' => $sa['client_email'],
                    'scope' => 'https://www.googleapis.com/auth/firebase.messaging',
                    'aud' => 'https://oauth2.googleapis.com/token',
                    'iat' => $now,
                    'exp' => $now + 3600,
                ]));
            openssl_sign($jwt, $sig, $sa['private_key'], OPENSSL_ALGO_SHA256);
            $jwt .= '.' . self::b64($sig);

            $res = Http::asForm()->timeout(10)->post('https://oauth2.googleapis.com/token', [
                'grant_type' => 'urn:ietf:params:oauth:grant-type:jwt-bearer',
                'assertion' => $jwt,
            ]);
            return $res->json('access_token');
        });
    }

    private static function b64(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }
}
