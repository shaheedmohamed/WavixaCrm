<?php

namespace App\Http\Controllers\Api;

use App\Events\CrmRealtimeEvent;
use App\Http\Controllers\Controller;
use App\Models\WhatsAppSession;
use App\Services\CallBridgeManager;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * CRM voice calls — protocol-level VoIP inside whatsapp-engine (zapo voip),
 * carried by the SAME multi-device pairing as messages. No second QR, no
 * Puppeteer, no per-number Chromium: the legacy whatsapp-callbridge is
 * retired. The mobile/web clients keep the exact legacy wire protocol
 * (REST control + PCM16 audio WebSocket), so no client changes are needed.
 */
class CrmCallController extends Controller
{
    private function wsSecret(): ?string
    {
        $s = env('CALL_WS_SECRET');
        if ($s) return $s;
        $f = '/var/www/Wavixa/whatsapp-callbridge/.wssecret';
        return is_file($f) ? trim(file_get_contents($f)) : null;
    }

    /**
     * Which number should serve this request: an explicit ?phone= (validated
     * against the caller's sessions), the conversation's owning session phone,
     * the user's own connected session, or the default system number.
     */
    private function callerPhone(Request $request): string
    {
        $user = $request->user();
        $explicit = preg_replace('/\D/', '', (string) $request->input('phone'));
        if ($explicit) {
            $owns = $user && WhatsAppSession::where('phone_number', 'like', "%{$explicit}")->exists();
            if ($owns || ($user && in_array($user->crm_role, ['owner', 'admin']))) return $explicit;
        }
        if ($convId = $request->input('conversation_id')) {
            $conv = \App\Models\WhatsAppConversation::find($convId);
            if ($conv?->session?->phone_number) return $conv->session->phone_number;
        }
        // Ring-pinned session: the incoming-call event that pushed to THIS user
        // remembers which engine session it rang on. Without this an agent (no
        // session of their own) answering a pharmacy ring resolves to the
        // fallback default number — the state/answer/hangup hit the wrong
        // session and the call can never be picked up. 30min TTL: it is really
        // "the session this user most recently had call activity on", which is
        // also the right choice for their outgoing dials.
        if ($user) {
            $pinnedId = Cache::get("callring_user_{$user->id}");
            if ($pinnedId) {
                $pinned = WhatsAppSession::find($pinnedId);
                if ($pinned?->phone_number) return $pinned->phone_number;
            }
        }
        $sess = $user ? WhatsAppSession::where('user_id', $user->id)
            ->where('status', 'connected')->latest('connected_at')->first() : null;
        return $sess?->phone_number ?: '201024520482';
    }

    private function engineBase(): string
    {
        return rtrim(config('services.whatsapp.url', env('WHATSAPP_SERVICE_URL', 'http://127.0.0.1:3005')), '/');
    }

    private function engineHttp(int $timeout = 15)
    {
        return Http::timeout($timeout)->withHeaders([
            'Authorization' => 'Bearer ' . config('services.whatsapp.api_key', env('WHATSAPP_SERVICE_API_KEY')),
        ]);
    }

    /**
     * The engine session carrying this phone's calls — the same connected
     * session that already carries its messages. Null when the number has
     * no paired session at all.
     */
    private function engineSessionForPhone(string $phone): ?WhatsAppSession
    {
        $q = fn () => WhatsAppSession::where('phone_number', $phone)
            ->orWhere('phone_number', 'like', '%' . substr($phone, -10));
        return $q()->where('status', 'connected')->latest('id')->first()
            ?? $q()->latest('id')->first();
    }

    /** phone → engine /call/* base URL or null. */
    private function engineCallBase(string $phone): ?string
    {
        $session = $this->engineSessionForPhone($phone);
        if (!$session) return null;
        return $this->engineBase() . '/internal/sessions/' . $session->nodeUserId() . '/call';
    }

    private function post(string $base, string $path, array $body = [], int $timeout = 15)
    {
        try {
            $r = $this->engineHttp($timeout)->post($base . $path, $body);
            return $r->json() ?? ['ok' => false, 'err' => 'bad engine response'];
        } catch (\Throwable $e) {
            return ['ok' => false, 'err' => 'engine unreachable: ' . $e->getMessage()];
        }
    }

    /** Human-readable failure when the number simply is not paired/live. */
    private function unpaired(string $phone)
    {
        return response()->json([
            'ok' => false,
            'ready' => false,
            'err' => 'الرقم ده مش متصل بواتساب دلوقتي — اربطه من صفحة الأجهزة الأول',
            'phone' => $phone,
        ], 409);
    }

    /**
     * Read-only call status — pages poll it per device. With the engine
     * path there is nothing to provision: a connected messages session is
     * automatically call-capable.
     */
    public function status(Request $request)
    {
        $phone = $this->callerPhone($request);
        $base = $this->engineCallBase($phone);
        if (!$base) {
            return response()->json(['ready' => false, 'provisioned' => false, 'phone' => $phone]);
        }
        try {
            $j = $this->engineHttp(6)->get($base . '/state')->json() ?? [];
        } catch (\Throwable $e) {
            $j = [];
        }
        return response()->json([
            'ready' => (bool) ($j['ready'] ?? false),
            'online' => (bool) ($j['online'] ?? true),
            'provisioned' => true,
            'phone' => $phone,
            'callState' => $j['callState'] ?? 'idle',
        ]);
    }

    public function state(Request $request)
    {
        $phone = $this->callerPhone($request);
        $base = $this->engineCallBase($phone);
        if (!$base) return $this->unpaired($phone);
        try {
            $r = $this->engineHttp(8)->get($base . '/state');
            $j = $r->json() ?? ['ready' => false];
            $j['phone'] = $phone;
            return response()->json($j);
        } catch (\Throwable $e) {
            return response()->json(['ready' => false, 'phone' => $phone, 'err' => $e->getMessage()]);
        }
    }

    /**
     * Legacy endpoint — the second WhatsApp Web QR no longer exists. Calls
     * ride the same pairing as messages, so there is never anything to scan.
     */
    public function pairingQr(Request $request)
    {
        abort(404, 'لم يعد هناك QR للمكالمات — المكالمات تعمل بنفس اقتران الرسائل');
    }

    /**
     * Kept for UI compatibility — "enable calls for my number" is now a
     * no-op that just reports whether the messages session is live.
     */
    public function link(Request $request)
    {
        $phone = $this->callerPhone($request);
        $base = $this->engineCallBase($phone);
        if (!$base) {
            return response()->json(['ok' => false, 'phone' => $phone, 'ready' => false], 409);
        }
        try {
            $state = $this->engineHttp(6)->get($base . '/state')->json();
        } catch (\Throwable $e) {
            $state = null;
        }
        return response()->json([
            'ok' => true,
            'phone' => $phone,
            'created' => false,
            'ready' => (bool) ($state['ready'] ?? false),
            'online' => (bool) ($state['online'] ?? true),
        ]);
    }

    public function dial(Request $request)
    {
        $raw = trim((string) $request->input('to'));
        $to = preg_replace('/\D/', '', $raw);
        if (stripos($raw, '@g.us') !== false || preg_match('/^120363\d+$/', $to)) {
            $to .= '@g.us';
        }
        if (!$to || $to === '@g.us') return response()->json(['ok' => false, 'err' => 'missing number'], 422);

        $phone = $this->callerPhone($request);
        $base = $this->engineCallBase($phone);
        if (!$base) return $this->unpaired($phone);

        // The engine offer path resolves devices, encrypts the call key and
        // negotiates relays — a few seconds at most, but never the 10-40s UI
        // walk the Puppeteer bridge needed. 20s is generous headroom.
        return response()->json($this->post($base . '', '/dial', ['to' => $to, 'video' => $request->boolean('video')], 20));
    }

    public function answer(Request $request)  { return $this->callCtl($request, '/answer'); }
    public function reject(Request $request)  { return $this->callCtl($request, '/reject'); }
    public function hangup(Request $request)  { return $this->callCtl($request, '/hangup'); }
    public function mute(Request $request)    { return $this->callCtl($request, '/mute', ['mute' => $request->boolean('mute', true)]); }

    private function callCtl(Request $request, string $path, array $body = [])
    {
        $base = $this->engineCallBase($this->callerPhone($request));
        if (!$base) return response()->json(['ok' => false, 'err' => 'no engine session'], 503);
        return response()->json($this->post($base, $path, $body));
    }

    /**
     * Call log — every call bubble across the account's visible sessions,
     * newest first, shaped for the mobile «المكالمات» screen. Structured
     * fields come from the payload written at log time; legacy rows fall
     * back to parsing the Arabic body.
     */
    public function history(Request $request)
    {
        $user = $request->user();
        $owner = ($user->crm_role === 'agent' && $user->crm_parent_id)
            ? (\App\Models\User::find($user->crm_parent_id) ?: $user)
            : $user;

        $sessionIds = \App\Models\WhatsAppSession::where('user_id', $owner->id)->pluck('id');
        if ($sessionIds->isEmpty()) {
            return response()->json(['ok' => true, 'calls' => []]);
        }

        $limit = min(200, max(1, (int) $request->input('limit', 100)));
        $query = \App\Models\WhatsAppMessage::whereIn('session_id', $sessionIds)
            ->where('message_type', 'call')
            ->orderByDesc('timestamp')
            ->orderByDesc('id')
            ->limit($limit);
        if ($before = $request->input('before_id')) {
            $query->where('id', '<', (int) $before);
        }
        $rows = $query->get();

        // Batch-load the conversations for contact names/avatars.
        $convIds = $rows->pluck('conversation_id')->filter()->unique()->values();
        $convs = \App\Models\WhatsAppConversation::whereIn('id', $convIds)->get()->keyBy('id');

        $calls = $rows->map(function ($m) use ($convs) {
            $p = $m->payload['call'] ?? null;
            $body = (string) $m->message;
            $answered = $p['answered'] ?? (!str_contains($body, 'فائتة') && !str_contains($body, 'لم يتم الرد'));
            $duration = $p['duration'] ?? null;
            if ($duration === null && preg_match('/(\d+):(\d{2})/', $body, $mm)) {
                $duration = ((int) $mm[1]) * 60 + (int) $mm[2];
            }
            $conv = $m->conversation_id ? $convs->get($m->conversation_id) : null;
            $peer = preg_replace('/\D/', '', (string) ($m->direction === 'outgoing' ? $m->to : $m->from));
            return [
                'id' => $m->id,
                'peer' => $peer,
                'direction' => $m->direction,
                'answered' => (bool) $answered,
                'missed' => !$answered,
                'duration' => $duration ? (int) $duration : 0,
                'video' => (bool) ($p['video'] ?? str_contains($body, 'فيديو')),
                'answered_elsewhere' => (bool) ($p['answered_elsewhere'] ?? false),
                'at' => optional($m->timestamp)->toIso8601String(),
                'conversation_id' => $m->conversation_id,
                'contact_name' => $conv?->contact_name,
                'contact_phone' => $conv?->contact_phone,
                'contact_avatar' => $conv?->contact_avatar,
                'session_id' => $m->session_id,
                'body' => $body,
            ];
        })->values();

        return response()->json(['ok' => true, 'calls' => $calls]);
    }

    /**
     * Short-lived HMAC ticket for the call-audio WebSocket. The engine
     * validates the same HMAC shape the bridge did (uid.exp.sha256), and the
     * socket rides nginx /engine-api/call-ws/<sessionId> → engine :3005.
     */
    public function wsTicket(Request $request)
    {
        $secret = $this->wsSecret();
        if (!$secret) return response()->json(['ok' => false, 'err' => 'ws secret not configured'], 500);
        $uid = $request->user()->id;
        $exp = (time() + 120) * 1000; // ms — matches engine Date.now() check
        $sig = hash_hmac('sha256', "{$uid}.{$exp}", $secret);
        $scheme = $request->secure() ? 'wss' : 'ws';
        $phone = $this->callerPhone($request);
        $session = $this->engineSessionForPhone($phone);
        if (!$session) return response()->json(['ok' => false, 'err' => 'no engine session'], 503);
        $sid = $session->nodeUserId();
        return response()->json([
            'ok' => true,
            'ticket' => "{$uid}.{$exp}.{$sig}",
            'url' => "{$scheme}://{$request->getHost()}/engine-api/call-ws/" . urlencode($sid),
        ]);
    }

    /**
     * Bridge → CRM call events. Runs behind VerifyServiceSignature
     * (X-Service-Signature HMAC over the raw JSON body).
     * Broadcasts to the owner of the bridge number's WhatsApp session.
     */
    public function event(Request $request)
    {
        $phone = (string) $request->input('bridgePhone');
        // One number can have several session rows (re-pairs); a stale
        // disconnected row must never win the lookup or events, pushes and
        // call-log bubbles all land on a dead account's session.
        $sessionQuery = fn () => WhatsAppSession::where('phone_number', $phone)
            ->orWhere('phone_number', 'like', '%' . substr($phone, -10));
        $session = $sessionQuery()->where('status', 'connected')->latest('id')->first()
            ?? $sessionQuery()->latest('id')->first();
        $ownerId = $session?->user_id;
        if (!$ownerId) return response()->json(['ok' => true, 'skipped' => 'no owner']);

        try {
            // Owner AND the agent the peer's chat is assigned to — the push
            // path already targets both, and an agent watching the CRM with
            // the app open must see the incoming call pop live too, not just
            // the session owner.
            $rtTargets = collect([$ownerId]);
            if ($request->filled('peer')) {
                $rtPeer = preg_replace('/\D/', '', (string) $request->input('peer'));
                $rtConv = \App\Models\WhatsAppConversation::where('session_id', $session->id)
                    ->where(function ($q) use ($rtPeer) {
                        $q->where('contact_phone', $rtPeer)
                          ->orWhere('contact_jid', 'like', "%{$rtPeer}%");
                    })->first();
                if ($rtConv?->assigned_agent_id) $rtTargets->push($rtConv->assigned_agent_id);
            }
            foreach ($rtTargets->filter()->unique() as $rtUid) {
                event(new CrmRealtimeEvent($rtUid, 'call.event', [
                    'event' => $request->input('event'),
                    'callState' => $request->input('callState'),
                    'peer' => $request->input('peer'),
                    'reason' => $request->input('reason'),
                    'video' => $request->boolean('video'),
                ]));
            }
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (call.event) failed: ' . $e->getMessage());
        }

        // Call finished → drop a call-log bubble into the CRM conversation,
        // mirroring WhatsApp's own "Voice call" chat entry. Only real call
        // attempts count — a 'dialing' end means the call was never placed.
        if ($request->input('event') === 'state' && $request->input('callState') === 'idle'
            && $request->filled('peer')
            && in_array($request->input('prevState'), ['ringing', 'connecting', 'active', 'incoming'])) {
            $this->logCallMessage($request, $session);
            $this->pushCallEnded($request, $session, $ownerId);
        }

        // Incoming call → data-only high-priority push so the app wakes and
        // renders a real full-screen ringing UI even when killed/locked.
        if ($request->input('event') === 'state' && $request->input('callState') === 'incoming'
            && $request->filled('peer')) {
            $this->pushIncomingCall($request, $session, $ownerId);
        }
        return response()->json(['ok' => true]);
    }

    /** Owner + the agent the peer's chat is assigned to. */
    private function callTargets($session, string $peer): array
    {
        $conv = \App\Models\WhatsAppConversation::where('session_id', $session->id)
            ->where(function ($q) use ($peer) {
                $q->where('contact_phone', $peer)
                  ->orWhere('contact_jid', 'like', "%{$peer}%");
            })->first();
        return [$conv, collect([$session->user_id, $conv?->assigned_agent_id])
            ->filter()->unique()->values()];
    }

    /** FCM data "call.incoming" → app renders its own full-screen call UI. */
    private function pushIncomingCall(Request $request, $session, int $ownerId): void
    {
        try {
            $peer = preg_replace('/\D/', '', (string) $request->input('peer'));
            // WALOG emit + the 10s collection probe + the peer-resolve
            // re-notify can each POST 'incoming' for a single ringing call —
            // every FCM re-fires the app's full-screen intent, which is the
            // "app reopens itself" complaint. One push per ring.
            if (!Cache::add("callpush_in_{$session->id}_{$peer}", 1, 75)) {
                return;
            }
            [$conv, $targets] = $this->callTargets($session, $peer);
            $caller = $conv?->contact_name ?: "+{$peer}";
            foreach ($targets as $uid) {
                Cache::put("callring_user_{$uid}", $session->id, now()->addMinutes(30));
                \App\Services\ExpoPushService::sendDataPush($uid, [
                    'type' => 'call.incoming',
                    'conversation_id' => $conv?->id,
                    'peer' => $peer,
                    'caller' => $caller,
                    'video' => $request->boolean('video') ? '1' : '0',
                ]);
            }
        } catch (\Throwable $e) {
            Log::debug('CRM push (call.incoming) failed: ' . $e->getMessage());
        }
    }

    /**
     * FCM data "call.end" cancels the ringing UI on every target device; an
     * unanswered incoming call additionally leaves a normal missed-call
     * notification so there is a tray trace like WhatsApp.
     */
    private function pushCallEnded(Request $request, $session, int $ownerId): void
    {
        try {
            $peer = preg_replace('/\D/', '', (string) $request->input('peer'));
            [$conv, $targets] = $this->callTargets($session, $peer);
            foreach ($targets as $uid) {
                \App\Services\ExpoPushService::sendDataPush($uid, [
                    'type' => 'call.end',
                    'conversation_id' => $conv?->id,
                    'peer' => $peer,
                ]);
            }
            if ($request->input('direction') === 'in' && !$request->boolean('answered')
                && $request->input('reason') !== 'accepted_elsewhere'
                && $request->input('reason') !== 'rejected_elsewhere') {
                $caller = $conv?->contact_name ?: "+{$peer}";
                foreach ($targets as $uid) {
                    \App\Services\ExpoPushService::notifyIncoming(
                        $uid, 'مكالمة فائتة', "{$caller} حاول الاتصال بك",
                        ['conversation_id' => $conv?->id, 'type' => 'call.missed']
                    );
                }
            }
        } catch (\Throwable $e) {
            Log::debug('CRM push (call.end) failed: ' . $e->getMessage());
        }
    }

    /** Persist a call-log message row + broadcast it like a normal message. */
    private function logCallMessage(Request $request, $session): void
    {
        try {
            $peer = preg_replace('/\D/', '', (string) $request->input('peer'));
            $direction = $request->input('direction') === 'in' ? 'incoming' : 'outgoing';
            $reason = (string) $request->input('reason');
            // A companion session rings alongside the physical phone: when
            // the user answers (or rejects) on the phone itself, this leg
            // ends with *_elsewhere — the call was NOT missed, and "answered"
            // here means "the account answered somewhere".
            $answeredElsewhere = $reason === 'accepted_elsewhere';
            $answered = (bool) $request->input('answered') || $answeredElsewhere;
            $duration = (int) $request->input('duration', 0);
            $dur = sprintf('%d:%02d', intdiv($duration, 60), $duration % 60);
            $kind = $request->boolean('video') ? 'فيديو' : 'صوتية';

            $body = match (true) {
                $direction === 'outgoing' && $answered => "مكالمة {$kind} • {$dur}",
                $direction === 'outgoing' => "مكالمة {$kind} • لم يتم الرد",
                $answered && $duration > 0 => "مكالمة {$kind} واردة • {$dur}",
                $answered => "مكالمة {$kind} واردة",
                default => "مكالمة {$kind} فائتة",
            };

            $conversation = \App\Models\WhatsAppConversation::where('session_id', $session->id)
                ->where(function ($q) use ($peer) {
                    $q->where('contact_phone', $peer)
                      ->orWhere('contact_jid', 'like', "%{$peer}%");
                })->first();
            if (!$conversation) {
                $conversation = \App\Models\WhatsAppConversation::create([
                    'session_id' => $session->id,
                    'user_id' => $session->user_id,
                    'contact_jid' => "{$peer}@s.whatsapp.net",
                    'contact_phone' => $peer,
                    'contact_name' => "+{$peer}",
                    'last_message_at' => now(),
                    'unread_count' => 0,
                ]);
            }

            $msg = \App\Models\WhatsAppMessage::create([
                'user_id' => $session->user_id,
                'session_id' => $session->id,
                'conversation_id' => $conversation->id,
                'message_id' => 'call_' . uniqid(),
                'from' => $direction === 'outgoing' ? $session->phone_number : $peer,
                'to' => $direction === 'outgoing' ? $peer : $session->phone_number,
                'message' => $body,
                'message_type' => 'call',
                'direction' => $direction,
                'status' => \App\Models\WhatsAppMessage::STATUS_DELIVERED,
                'payload' => [
                    'call' => [
                        'answered' => $answered,
                        'duration' => $duration,
                        'video' => $request->boolean('video'),
                        'reason' => $reason ?: null,
                        'answered_elsewhere' => $answeredElsewhere,
                    ],
                ],
                'sent_at' => now(),
                'delivered_at' => now(),
                'timestamp' => now(),
            ]);

            $convUpdate = [
                'last_message' => $body,
                'last_message_type' => 'call',
                'last_message_at' => now(),
                'last_message_direction' => $direction,
                'last_message_status' => \App\Models\WhatsAppMessage::STATUS_DELIVERED,
            ];
            if ($direction === 'incoming' && !$answered) {
                $convUpdate['unread_count'] = ($conversation->unread_count ?? 0) + 1;
            }
            $conversation->update($convUpdate);

            $freshConv = $conversation->fresh([
                'assignedAgent:id,name',
                'resolvedBy:id,name',
                'lastOutgoingUser:id,name',
                'transferredBy:id,name',
            ]);
            event(new CrmRealtimeEvent($session->user_id, 'message.new', [
                'session_id' => $session->id,
                'conversation_id' => $conversation->id,
                'conversation' => $freshConv ? array_merge(
                    $freshConv->only([
                        'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                        'contact_avatar', 'last_message', 'last_message_at',
                        'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                        'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                        'rating', 'rating_note', 'last_outgoing_user_id',
                    ]),
                    [
                        'assigned_agent' => $freshConv->assignedAgent ? [
                            'id' => $freshConv->assignedAgent->id,
                            'name' => $freshConv->assignedAgent->name,
                        ] : null,
                        'last_outgoing_user' => $freshConv->lastOutgoingUser ? [
                            'id' => $freshConv->lastOutgoingUser->id,
                            'name' => $freshConv->lastOutgoingUser->name,
                        ] : null,
                    ]
                ) : null,
                'message' => $msg->toArray(),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM call-log message failed: ' . $e->getMessage());
        }
    }
}
