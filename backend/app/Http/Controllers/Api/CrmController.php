<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\CrmGroup;
use App\Models\LoginHistory;
use App\Models\User;
use App\Services\DeviceInfoService;
use App\Services\FraudDetectionService;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSendAttempt;
use App\Models\WhatsAppSession;
use App\Services\CrmConversationPrivacy;
use App\Services\CrmSubscriptionService;
use App\Services\WhatsAppEngineReconciler;
use Illuminate\Database\QueryException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;

class CrmController extends Controller
{
    private string $engineUrl;
    private string $apiKey;
    protected CrmSubscriptionService $subscriptionService;

    public function __construct(CrmSubscriptionService $subscriptionService)
    {
        $this->subscriptionService = $subscriptionService;
        $this->engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
        $this->apiKey = config('services.whatsapp.api_key', 'wavixa-local-api-key-2026');
    }

    private function engineClient()
    {
        // Engine-internal usync/device queries can take ~25-50s on large or
        // poison-JID groups — 75s exceeds that ceiling cleanly while staying
        // under mobile's 80s send timeout.
        return Http::withHeaders([
            'Authorization' => 'Bearer ' . $this->apiKey,
        ])->timeout(75);
    }

    /**
     * Known PN↔LID pair for this destination — the engine seeds its mapping
     * cache from it, so sends never depend on the flaky `lid` usync lookup
     * (one bad <user> node silently drops the whole iq, and since Dec-04 that
     * costs ~60s per send plus wrong-form addressing on migrated contacts).
     */
    private function peerLidParams(string $dest): array
    {
        if (str_ends_with($dest, '@g.us')) {
            return [];
        }
        $jid = str_contains($dest, '@')
            ? $dest
            : preg_replace('/\D/', '', $dest) . '@s.whatsapp.net';
        $row = DB::table('whatsapp_lid_mappings')
            ->where('pn', $jid)
            ->orWhere('lid', $jid)
            ->first();
        return $row ? ['lid' => $row->lid, 'pn' => $row->pn] : [];
    }

    /**
     * Resolve the owner user for the current authenticated CRM user.
     * If user is owner, returns self. If agent, returns parent owner.
     */
    private function resolveOwner(): User
    {
        /** @var User $user */
        return $this->resolveOwnerFor(Auth::user());
    }

    private function resolveOwnerFor(User $user): User
    {
        if ($user->crm_role === 'agent' && $user->crm_parent_id) {
            $parent = User::find($user->crm_parent_id);
            if ($parent) {
                return $parent;
            }
        }
        return $user;
    }

    /**
     * The agent currently holding this conversation's lock, or null when the
     * caller may write. Owners/admins are never blocked — only other agents.
     */
    private function conversationLocker(WhatsAppConversation $conversation, User $user): ?User
    {
        if ($user->crm_role !== 'agent') {
            return null;
        }
        // Group chats are collaborative by nature — any teammate may reply.
        if ($this->isGroupConv($conversation)) {
            return null;
        }
        if (!$conversation->assigned_agent_id || $conversation->assigned_agent_id === $user->id) {
            return null;
        }
        $holder = User::find($conversation->assigned_agent_id);
        if (!$holder) {
            $conversation->forceFill(['assigned_agent_id' => null, 'assigned_at' => null])->save();
            return null;
        }
        return $holder;
    }

    /**
     * Restrict a conversation query to what this agent may see: a 1:1 chat
     * claimed by a colleague drops off every other board — the holder alone
     * keeps it. Groups stay collaborative and the unassigned pool stays
     * shared; owners/admins keep full visibility.
     */
    /**
     * "غير مقروءة" filter — a chat qualifies on real unread traffic OR a
     * per-user manual mark (the flag used to live only in the app's
     * AsyncStorage, so the server filter never saw marked chats). The
     * EXISTS covers session/LID twin rows via contact_jid, same as the
     * is_muted subselect: a mark on any sibling surfaces the listed row.
     */
    private function applyUnreadFilter($query, $user): void
    {
        $marks = \DB::table('crm_conversation_unread_marks as um')
            ->join('whatsapp_conversations as umc', 'umc.id', '=', 'um.conversation_id')
            ->selectRaw('1')
            ->whereColumn('umc.contact_jid', 'whatsapp_conversations.contact_jid')
            ->where('um.user_id', $user->id)
            ->limit(1);

        $query->where(fn ($q) => $q->where('unread_count', '>', 0)->orWhereExists($marks));
    }

    private function applyAgentVisibility($query, User $user): void
    {
        if ($user->crm_role !== 'agent') {
            return;
        }
        $query->where(function ($q) use ($user) {
            $q->whereNull('assigned_agent_id')
              ->orWhere('assigned_agent_id', $user->id)
              ->orWhere('contact_jid', 'like', '%@g.us')
              // Assignment pointing at a deleted account is a stale lock,
              // same rule conversationLocker applies: the chat stays in the
              // pool so a teammate can still pick it up.
              ->orWhere(function ($w) {
                  $w->whereNotNull('assigned_agent_id')
                    ->whereNotExists(function ($sub) {
                        $sub->select(\DB::raw(1))
                            ->from('users')
                            ->whereColumn('users.id', 'whatsapp_conversations.assigned_agent_id');
                    });
              });
        });
    }

    /** WhatsApp group conversations live under @g.us JIDs. */
    private function isGroupConv(WhatsAppConversation $conversation): bool
    {
        return str_ends_with((string) $conversation->contact_jid, '@g.us');
    }

    /**
     * The sessions.status column lags the engine: a missed status webhook or
     * a single failed /health probe (whatsapp:sync-sessions marks every
     * session disconnected on one timeout) leaves a live socket stamped
     * "disconnected" and blocks every send with "الجهاز غير متصل". Before
     * refusing an action on that stale row, ask the engine directly and
     * heal the row when the session is actually up.
     */
    private function sessionIsLive(WhatsAppSession $session): bool
    {
        if ($session->status === 'connected') {
            return true;
        }
        foreach (array_filter([$session->session_token, (string) $session->user_id]) as $nodeId) {
            try {
                $res = $this->engineClient()->timeout(6)
                    ->get("{$this->engineUrl}/api/whatsapp/status/{$nodeId}");
                if (($res->json()['status'] ?? null) === 'connected') {
                    $session->update(['status' => 'connected', 'last_activity_at' => now()]);
                    return true;
                }
            } catch (\Throwable $e) {
                // Engine unreachable for this id — try the next alias.
            }
        }
        return false;
    }

    private function lockedResponse(?User $locker)
    {
        return response()->json([
            'success' => false,
            'message' => 'هذه المحادثة يتعامل معاها ' . ($locker?->name ?? 'موظف آخر') . ' حالياً',
            'locked_by' => $locker?->name,
        ], 423);
    }

    /** Max simultaneous open chats a single agent may hold. */
    private const MAX_ACTIVE_CHATS = 5;

    /** Per-agent override — null column falls back to the default cap. */
    private function agentChatCap(?User $user): int
    {
        return $user?->max_active_chats ?: self::MAX_ACTIVE_CHATS;
    }

    /** Open (unresolved) conversations currently held by this team member. */
    private function activeChatsCount(int $userId): int
    {
        return WhatsAppConversation::where('assigned_agent_id', $userId)
            ->whereNull('resolved_at')
            ->count();
    }

    private function claimErrorResponse(array $err)
    {
        return response()->json([
            'success' => false,
            'message' => $err['message'],
            'code' => $err['code'] ?? null,
        ], $err['http'] ?? 409);
    }

    /**
     * A human send from the CRM is live traffic on the thread — reopen a
     * completed chat exactly like a phone-side reply does in the webhook
     * (re-pool: clear the resolved flag AND the stale assignment). The
     * webhook can't do this for CRM sends: those arrive with a stored
     * message_id, which it must ignore or campaign echoes would empty the
     * resolved tab. Merged into the send path's own conversation update.
     */
    private function humanSendReopenPatch(WhatsAppConversation $conversation): array
    {
        if (!$conversation->resolved_at) {
            return [];
        }
        return [
            'resolved_at' => null,
            'resolved_by' => null,
            'assigned_agent_id' => null,
            'assigned_at' => null,
        ];
    }

    /**
     * Atomically claim a conversation for an agent. Returns null when the
     * caller may proceed (owners/admins never hold chats) or the claim
     * succeeded; an error array when the chat is held by a colleague or the
     * agent hit the active-chat cap.
     *
     * Concurrency: the conversation row is locked FOR UPDATE inside a
     * transaction so two agents racing the same chat can't both win, while a
     * named per-agent lock serializes the capacity check so parallel claims
     * on *different* chats can't both squeeze under the cap.
     */
    private function attemptClaim(WhatsAppConversation $conversation, User $user): ?array
    {
        if ($user->crm_role !== 'agent') {
            return null;
        }
        // Groups are never exclusively claimed — everyone may work in them.
        if ($this->isGroupConv($conversation)) {
            return null;
        }
        if (!$conversation->resolved_at && $conversation->assigned_agent_id === $user->id) {
            return null; // already mine — idempotent
        }

        $capLock = 'crm_cap_' . $user->id;
        $got = (int) (\DB::select('SELECT GET_LOCK(?, 8) AS l', [$capLock])[0]->l ?? 0);
        if (!$got) {
            return ['http' => 409, 'code' => 'CLAIM_BUSY', 'message' => 'جرب استلام المحادثة تاني'];
        }

        try {
            $result = \DB::transaction(function () use ($conversation, $user) {
                $fresh = WhatsAppConversation::whereKey($conversation->id)->lockForUpdate()->first();
                if (!$fresh) {
                    return 'gone';
                }
                if ($fresh->assigned_agent_id && !$fresh->resolved_at) {
                    if ($fresh->assigned_agent_id === $user->id) {
                        return 'mine';
                    }
                    if (User::whereKey($fresh->assigned_agent_id)->exists()) {
                        return 'taken';
                    }
                }
                if ($this->activeChatsCount($user->id) >= $this->agentChatCap($user)) {
                    return 'full';
                }
                $fresh->forceFill([
                    'assigned_agent_id' => $user->id,
                    'assigned_at' => now(),
                    // Claiming a completed chat reopens it for the new handler.
                    'resolved_at' => null,
                    'resolved_by' => null,
                ])->save();
                return 'ok';
            }, 3); // deadlocks on the lock race retry automatically
        } finally {
            \DB::select('SELECT RELEASE_LOCK(?)', [$capLock]);
        }

        if ($result === 'ok' || $result === 'mine') {
            $conversation->refresh();
            $this->broadcastConversation($conversation);
            return null;
        }

        return match ($result) {
            'taken' => ['http' => 423, 'code' => 'ALREADY_ASSIGNED', 'message' => 'موظف آخر استلم المحادثة دي'],
            'full' => ['http' => 409, 'code' => 'MAX_ACTIVE_CHATS', 'message' => 'وصلت للحد الأقصى (' . $this->agentChatCap($user) . ' محادثات مفتوحة) — أنهي شات أو حوّله لزميل الأول'],
            default => ['http' => 404, 'code' => 'NOT_FOUND', 'message' => 'المحادثة غير موجودة'],
        };
    }

    /** Push assignment/resolution changes to every agent on the CRM channel. */
    private function broadcastConversation(WhatsAppConversation $conversation): void
    {
        try {
            $conversation->loadMissing(['assignedAgent:id,name', 'resolvedBy:id,name', 'lastOutgoingUser:id,name', 'transferredBy:id,name']);
            event(new \App\Events\CrmRealtimeEvent($conversation->user_id, 'conversation.update', [
                'conversation' => array_merge(
                    $conversation->only([
                        'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                        'contact_avatar', 'last_message', 'last_message_at',
                        'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                        'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                        'rating', 'rating_note', 'last_outgoing_user_id',
                        'transferred_by', 'transferred_at', 'transfer_count',
                        'presence', 'last_seen_at', 'snoozed_until', 'snoozed_by',
                    ]),
                    [
                        'assigned_agent' => $conversation->assignedAgent ? [
                            'id' => $conversation->assignedAgent->id,
                            'name' => $conversation->assignedAgent->name,
                        ] : null,
                        'resolved_by_agent' => $conversation->resolvedBy ? [
                            'id' => $conversation->resolvedBy->id,
                            'name' => $conversation->resolvedBy->name,
                        ] : null,
                        'last_outgoing_user' => $conversation->lastOutgoingUser ? [
                            'id' => $conversation->lastOutgoingUser->id,
                            'name' => $conversation->lastOutgoingUser->name,
                        ] : null,
                        'transferred_by_agent' => $conversation->transferredBy ? [
                            'id' => $conversation->transferredBy->id,
                            'name' => $conversation->transferredBy->name,
                        ] : null,
                    ]
                ),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (conversation) failed: ' . $e->getMessage());
        }
    }

    /**
     * Get IDs of sessions the given (or authenticated) user has permission to see.
     */
    private function getAllowedSessionIds(?User $user = null): array
    {
        $user = $user ?: Auth::user();
        $owner = $this->resolveOwnerFor($user);

        if ($user->crm_role === 'agent') {
            // Group membership takes precedence: agents in a group share the
            // group's sessions so the whole team works the same workload.
            if ($user->crm_group_id) {
                $group = CrmGroup::where('owner_id', $owner->id)->find($user->crm_group_id);
                $groupSessions = $group?->session_ids;
                if (is_array($groupSessions) && count($groupSessions) > 0) {
                    return WhatsAppSession::where('user_id', $owner->id)
                        ->whereIn('id', $groupSessions)
                        ->pluck('id')
                        ->toArray();
                }
                // Group with no sessions selected = all owner sessions (same
                // convention as an agent with no assigned_sessions).
            }

            $assigned = $user->crm_assigned_sessions;
            if (is_array($assigned) && count($assigned) > 0) {
                return WhatsAppSession::where('user_id', $owner->id)
                    ->whereIn('id', $assigned)
                    ->pluck('id')
                    ->toArray();
            }
        }

        return WhatsAppSession::where('user_id', $owner->id)->pluck('id')->toArray();
    }

    /**
     * Live "typing…" flags keyed by conversation id — written by the
     * chatstate webhook, self-pruned after ~12s without a refresh.
     */
    private function typingMap(int $ownerId): array
    {
        $fresh = now()->timestamp - 12;
        return array_filter(
            \Illuminate\Support\Facades\Cache::get("crm_typing:owner:{$ownerId}") ?: [],
            fn ($e) => ($e['t'] ?? 0) > $fresh
        );
    }

    /**
     * Serialize the CRM user payload shared by login() and me().
     */
    private function serializeCrmUser(User $user): array
    {
        $groupName = null;
        if ($user->crm_role === 'agent' && $user->crm_group_id) {
            $groupName = CrmGroup::whereKey($user->crm_group_id)->value('name');
        }

        $planLimits = null;
        try {
            $planLimits = $this->subscriptionService->getOwnerCrmLimits($this->resolveOwnerFor($user));
        } catch (\Throwable $e) {
            Log::warning("Could not compute CRM limits for user {$user->id}: " . $e->getMessage());
        }

        return [
            'id' => $user->id,
            'name' => $user->name,
            'email' => $user->email,
            'crm_role' => $user->crm_role ?? 'owner',
            'crm_parent_id' => $user->crm_parent_id,
            'assigned_sessions' => $user->crm_assigned_sessions ?? [],
            'group_id' => $user->crm_group_id,
            'group_name' => $groupName,
            'limits' => $planLimits,
            // Live workload counters — the chat UI shows "n/5" to agents.
            'active_chats' => $user->crm_role === 'agent' ? $this->activeChatsCount($user->id) : null,
            'max_active_chats' => $this->agentChatCap($user),
        ];
    }

    /**
     * CRM Login: Handles crm@crm.com and team agents
     */
    public function login(Request $request)
    {
        $request->validate([
            'email' => 'required|email',
            'password' => 'required|string',
        ]);

        $email = strtolower(trim($request->email));
        $user = User::where('email', $email)->first();

        if (!$user) {
            $this->recordFailedLogin($request, $email, null, 'unknown_email');
            FraudDetectionService::report('login_failed', 'medium', 'Failed CRM login attempt with unknown email', [
                'email' => $email,
            ]);
            return response()->json([
                'success' => false,
                'message' => 'بيانات الدخول غير صحيحة',
            ], 401);
        }

        if (!Hash::check($request->password, $user->password)) {
            $this->recordFailedLogin($request, $email, $user, 'invalid_password');
            FraudDetectionService::report('login_failed', 'medium', 'Failed CRM login attempt with invalid password', [
                'email' => $email,
            ]);
            return response()->json([
                'success' => false,
                'message' => 'كلمة المرور غير صحيحة',
            ], 401);
        }

        if ($user->status === 'suspended' || $user->status === 'inactive') {
            return response()->json([
                'success' => false,
                'message' => 'الحساب معطل حالياً، يرجى مراجعة المسؤول',
            ], 403);
        }

        // If crm@crm.com, guarantee owner role
        if ($user->email === 'crm@crm.com' && empty($user->crm_role)) {
            $user->update(['crm_role' => 'owner']);
        }

        $token = $user->createToken('crm-token')->plainTextToken;

        return response()->json([
            'success' => true,
            'message' => 'تم تسجيل الدخول بنجاح',
            'token' => $token,
            'user' => $this->serializeCrmUser($user),
        ]);
    }

    /**
     * Persist a failed CRM login attempt so it shows up in the Security Center.
     */
    private function recordFailedLogin(Request $request, string $email, ?User $user, string $reason): void
    {
        try {
            $info = DeviceInfoService::parse($request->userAgent());
            LoginHistory::create([
                'user_id' => $user?->id,
                'attempted_email' => $email,
                'ip_address' => $request->ip(),
                'user_agent' => $request->userAgent(),
                'device_name' => $info['name'],
                'device_type' => $info['device_type'],
                'browser' => $info['browser'],
                'os' => $info['os'],
                'success' => false,
                'failure_reason' => $reason,
                'login_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('Failed to record CRM login attempt: ' . $e->getMessage());
        }
    }

    /**
     * Current authenticated user profile
     */
    public function me()
    {
        /** @var User $user */
        $user = Auth::user();
        return response()->json([
            'success' => true,
            'user' => $this->serializeCrmUser($user),
        ]);
    }

    /**
     * Dashboard Overview Stats
     */
    public function stats()
    {
        $owner = $this->resolveOwner();
        $allowedSessionIds = $this->getAllowedSessionIds();

        $totalDevices = WhatsAppSession::whereIn('id', $allowedSessionIds)->count();
        $connectedDevices = WhatsAppSession::whereIn('id', $allowedSessionIds)->where('status', 'connected')->count();
        $totalAgents = User::where('crm_parent_id', $owner->id)->count();

        // One grouped count instead of three table scans; resolved tracks the
        // agent tab's own "resolved by me" semantics for non-owners.
        $caller = Auth::user();
        $convCounts = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->selectRaw('COUNT(*) AS total')
            ->selectRaw('COALESCE(SUM(unread_count > 0), 0) AS unread')
            ->selectRaw(
                $caller && $caller->crm_role === 'agent'
                    ? 'COALESCE(SUM(resolved_by = ' . (int) $caller->id . '), 0) AS resolved'
                    : 'COALESCE(SUM(resolved_at IS NOT NULL), 0) AS resolved'
            )
            ->first();

        // Range predicate — whereDate() wraps the column in DATE() and
        // defeats the created_at index on every call.
        $msgCounts = WhatsAppMessage::whereIn('session_id', $allowedSessionIds)
            ->where('created_at', '>=', now()->startOfDay())
            ->selectRaw("COALESCE(SUM(direction = 'outgoing'), 0) AS sent")
            ->selectRaw("COALESCE(SUM(direction = 'incoming'), 0) AS received")
            ->first();

        return response()->json([
            'success' => true,
            'stats' => [
                'total_devices' => $totalDevices,
                'connected_devices' => $connectedDevices,
                'total_agents' => $totalAgents,
                'total_conversations' => (int) ($convCounts->total ?? 0),
                'unread_conversations' => (int) ($convCounts->unread ?? 0),
                'resolved_conversations' => (int) ($convCounts->resolved ?? 0),
                'messages_sent_today' => (int) ($msgCounts->sent ?? 0),
                'messages_received_today' => (int) ($msgCounts->received ?? 0),
            ],
        ]);
    }

    /**
     * Message-origin stats — the "جرد حسب المكان" view.
     *
     * Three tiers of precision, because WhatsApp never sends the sender's IP
     * or GPS: country inferred from the phone prefix (every incoming
     * message), exact coordinates from shared location pins, and the address
     * a WhatsApp Business contact publishes on its profile.
     */
    public function messageOrigins(Request $request)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();

        $days = min(365, max(1, (int) $request->input('days', 0)));
        $msgQuery = WhatsAppMessage::whereIn('session_id', $allowedSessionIds)
            ->where('direction', 'incoming');
        if ($days) {
            $msgQuery->where('created_at', '>=', now()->subDays($days));
        }

        $byCountry = (clone $msgQuery)
            ->selectRaw('sender_country, COUNT(*) as messages, MAX(created_at) as last_message_at')
            ->whereNotNull('sender_country')
            ->groupBy('sender_country')
            ->orderByDesc('messages')
            ->get();

        $totalIncoming = (clone $msgQuery)->count();
        $withCountry = (clone $msgQuery)->whereNotNull('sender_country')->count();
        $sharedPins = (clone $msgQuery)->whereNotNull('latitude')->whereNotNull('longitude')->count();

        // Contacts with an exact known location: either a published business
        // address/pin or a shared location message.
        $located = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where(function ($q) {
                $q->whereNotNull('business_address')
                  ->orWhereNotNull('business_latitude');
            })
            ->orderByDesc('last_message_at')
            ->limit(500)
            ->get([
                'id', 'contact_name', 'contact_phone', 'contact_country',
                'business_address', 'business_latitude', 'business_longitude',
                'business_profile_checked_at', 'last_message_at',
            ]);

        // Recent shared pins (contact shares their live/static location).
        $pins = (clone $msgQuery)
            ->whereNotNull('latitude')
            ->whereNotNull('longitude')
            ->orderByDesc('created_at')
            ->limit(200)
            ->get(['id', 'conversation_id', 'from', 'latitude', 'longitude', 'message', 'created_at']);

        return response()->json([
            'success' => true,
            'totals' => [
                'incoming_messages' => $totalIncoming,
                'with_country' => $withCountry,
                'shared_pins' => $sharedPins,
                'business_profiles' => WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
                    ->whereNotNull('business_profile_checked_at')->count(),
                'located_contacts' => $located->count(),
            ],
            'by_country' => $byCountry,
            'located' => $located,
            'pins' => $pins,
        ]);
    }

    /**
     * Re-run the business-profile pull for one conversation on demand —
     * e.g. the first attempt ran while the device was offline.
     */
    public function refreshBusinessProfile(Request $request, int $id)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $id)
            ->first();
        if (!$conversation) {
            return response()->json(['success' => false, 'message' => 'المحادثة غير موجودة'], 404);
        }
        $conversation->update([
            'business_profile_attempts' => 0,
            'business_profile_checked_at' => null,
        ]);
        $conversation->increment('business_profile_attempts');
        \App\Jobs\FetchBusinessProfileJob::dispatch($conversation->id);

        return response()->json(['success' => true]);
    }

    /**
     * List linked WhatsApp devices
     */
    public function getDevices()
    {
        $allowedSessionIds = $this->getAllowedSessionIds();
        $devices = WhatsAppSession::whereIn('id', $allowedSessionIds)
            ->orderBy('id', 'asc')
            ->get();

        return response()->json([
            'success' => true,
            'devices' => $devices->map(function ($d) {
                return [
                    'id' => $d->id,
                    'session_token' => $d->session_token,
                    'device_name' => $d->device_name ?: ('ج' . $d->id),
                    'phone_number' => $d->phone_number,
                    'status' => $d->status,
                    'connected_at' => $d->connected_at,
                    'last_activity_at' => $d->last_activity_at,
                    'created_at' => $d->created_at,
                ];
            }),
        ]);
    }

    /**
     * Initialize / Add a new device (Generate QR code)
     */
    public function initDevice(Request $request)
    {
        /** @var User $user */
        $user = Auth::user();
        if ($user->crm_role === 'agent') {
            return response()->json(['success' => false, 'message' => 'غير مصرح للوكيل بإضافة أجهزة'], 403);
        }

        $owner = $this->resolveOwner();

        try {
            $this->subscriptionService->assertCanAddDevice($owner);
        } catch (\RuntimeException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'code' => 'DEVICE_LIMIT_REACHED',
            ], 403);
        }

        $existingCount = WhatsAppSession::where('user_id', $owner->id)->count();
        $autoName = 'ج' . ($existingCount + 1);

        $deviceName = trim($request->input('device_name') ?: $autoName);
        $sessionToken = 'crm_dev_' . Str::uuid()->toString();

        $session = WhatsAppSession::create([
            'user_id' => $owner->id,
            'session_token' => $sessionToken,
            'device_name' => $deviceName,
            'status' => 'pending',
            'qr_generated_at' => now(),
        ]);

        $phoneNumber = $request->input('phone_number');
        $payload = [];
        if ($phoneNumber) {
            // The pairing code binds to THIS number's WhatsApp account — a
            // local-format input (01024520482 or the bare 1024520482 we saw
            // ship to the engine) registers the code for a nonexistent
            // account and WhatsApp answers "Couldn't link device" on entry.
            $normalized = \App\Services\CrmContactBook::normalizePhone($phoneNumber);
            // Bare 10-digit Egyptian mobile (trunk 0 AND country code both
            // dropped) — normalizePhone only repairs the 0XXXXXXXXXX shape.
            if ($normalized !== null && strlen($normalized) === 10 && str_starts_with($normalized, '1')) {
                $normalized = '20' . $normalized;
            }
            if (!$normalized || strlen($normalized) < 11) {
                return response()->json([
                    'success' => false,
                    'message' => 'اكتب رقم الواتساب بالكود الدولي كاملًا بدون + — مثال: 201024520482',
                ], 422);
            }
            $payload['phone_number'] = $normalized;
        }

        try {
            $response = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/connect/{$sessionToken}", $payload);
            $data = $response->json();

            return response()->json([
                'success' => true,
                'device' => [
                    'id' => $session->id,
                    'session_token' => $sessionToken,
                    'device_name' => $deviceName,
                    'status' => 'pending',
                    'qr' => $data['qr'] ?? null,
                    'pairingCode' => $data['pairingCode'] ?? null,
                    'mode' => $data['mode'] ?? 'qr',
                ],
            ]);
        } catch (\Throwable $e) {
            Log::error("CRM initDevice engine error: " . $e->getMessage());
            return response()->json([
                'success' => true,
                'device' => [
                    'id' => $session->id,
                    'session_token' => $sessionToken,
                    'device_name' => $deviceName,
                    'status' => 'pending',
                    'qr' => null,
                ],
            ]);
        }
    }

    /**
     * Poll device status and QR code
     */
    public function getDeviceStatus($id)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();
        $session = WhatsAppSession::whereIn('id', $allowedSessionIds)->where('id', $id)->firstOrFail();

        $token = $session->session_token ?: (string) $session->id;
        try {
            $response = $this->engineClient()->get("{$this->engineUrl}/api/whatsapp/status/{$token}");
            if ($response->successful()) {
                $data = $response->json();
                // whatsapp_sessions.status enum only allows pending|connected|disconnected —
                // raw engine states (logged_out, reconnecting, error, ...) must be mapped or
                // the update throws and the QR/status never reaches the pairing modal.
                $engineStatus = (string) ($data['status'] ?? 'disconnected');
                $status = match ($engineStatus) {
                    'connected' => 'connected',
                    'pending', 'connecting', 'authenticating', 'reconnecting', 'syncing' => 'pending',
                    default => 'disconnected',
                };
                $phone = $data['phoneNumber'] ?? $session->phone_number;

                if ($status !== $session->status || ($phone && $phone !== $session->phone_number)) {
                    $session->update([
                        'status' => $status,
                        'phone_number' => $phone,
                        'connected_at' => $status === 'connected' ? ($session->connected_at ?: now()) : $session->connected_at,
                        'last_activity_at' => now(),
                    ]);
                }

                return response()->json([
                    'success' => true,
                    'data' => [
                        'id' => $session->id,
                        'device_name' => $session->device_name ?: ('ج' . $session->id),
                        'status' => $status,
                        'phoneNumber' => $phone,
                        'qr' => $data['qr'] ?? null,
                        'pairingCode' => $data['pairingCode'] ?? null,
                        'mode' => $data['mode'] ?? null,
                    ],
                ]);
            }
        } catch (\Throwable $e) {
            Log::warning("CRM getDeviceStatus engine error: " . $e->getMessage());
        }

        return response()->json([
            'success' => true,
            'data' => [
                'id' => $session->id,
                'device_name' => $session->device_name ?: ('ج' . $session->id),
                'status' => $session->status,
                'phoneNumber' => $session->phone_number,
                'qr' => null,
            ],
        ]);
    }

    /**
     * Reconnect device (Trigger new QR if disconnected)
     */
    public function reconnectDevice($id)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();
        $session = WhatsAppSession::whereIn('id', $allowedSessionIds)->where('id', $id)->firstOrFail();

        $token = $session->session_token ?: (string) $session->id;
        try {
            $response = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/connect/{$token}");
            $data = $response->json();
            $session->update(['status' => 'pending']);

            return response()->json([
                'success' => true,
                'data' => $data,
            ]);
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * Rename device
     */
    public function updateDevice(Request $request, $id)
    {
        $owner = $this->resolveOwner();
        $session = WhatsAppSession::where('user_id', $owner->id)->where('id', $id)->firstOrFail();

        $request->validate(['device_name' => 'required|string|max:100']);
        $session->update(['device_name' => trim($request->device_name)]);

        return response()->json([
            'success' => true,
            'message' => 'تم تحديث اسم الجهاز بنجاح',
            'device' => $session,
        ]);
    }

    /**
     * Disconnect device
     */
    public function disconnectDevice($id)
    {
        $owner = $this->resolveOwner();
        $session = WhatsAppSession::where('user_id', $owner->id)->where('id', $id)->firstOrFail();

        $token = $session->session_token ?: (string) $session->id;
        try {
            $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/disconnect/{$token}");
        } catch (\Throwable $e) {}

        $session->update(['status' => 'disconnected']);

        return response()->json([
            'success' => true,
            'message' => 'تم فصل الجهاز بنجاح',
        ]);
    }

    /**
     * Ask the paired phone for a full on-demand history sync. Results arrive
     * asynchronously at the whatsapp/history-sync webhook.
     */
    public function syncDeviceHistory($id)
    {
        $owner = $this->resolveOwner();
        $session = WhatsAppSession::where('user_id', $owner->id)->where('id', $id)->firstOrFail();

        if (!$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
        }

        $token = $session->session_token ?: (string) $session->id;
        try {
            try {
                $this->engineClient()->post("{$this->engineUrl}/internal/chats/sync-reads", [
                    'sessionId' => $token,
                ]);
            } catch (\Throwable $ignored) {}

            $res = $this->engineClient()->post("{$this->engineUrl}/internal/history/sync", [
                'sessionId' => $token,
            ]);
            $ok = (bool) ($res->json('success') ?? false);
            if ($ok) {
                // New run: zero the synced counters so the UI's counts and
                // progress reflect this pull, not leftovers from the last one.
                $session->update([
                    'history_sync_progress' => 1,
                    'history_synced_conversations' => 0,
                    'history_synced_messages' => 0,
                    'history_sync_request_id' => null,
                    'history_sync_last_chunk_at' => now(),
                ]);
            }
            return response()->json([
                'success' => $ok,
                'message' => $ok
                    ? 'تم إرسال طلب مزامنة المحادثات — ستظهر تباعاً خلال دقائق'
                    : ($res->json('message') ?? 'فشل طلب المزامنة'),
            ], $ok ? 200 : 500);
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'message' => 'خطأ في الاتصال بالمحرك: ' . $e->getMessage()], 500);
        }
    }

    /**
     * Per-device WhatsApp history-sync progress — the phone streams chunks
     * back asynchronously, the webhook keeps history_sync_progress updated,
     * and the chat UI polls this to render the "pulling chats" bar.
     */
    public function syncStatus()
    {
        $owner = $this->resolveOwner();
        $devices = WhatsAppSession::where('user_id', $owner->id)
            ->get(['id', 'device_name', 'status', 'history_sync_progress', 'history_synced_conversations', 'history_synced_messages', 'history_synced_at', 'history_sync_last_chunk_at'])
            ->map(fn ($s) => [
                'id' => $s->id,
                'device_name' => $s->device_name,
                'status' => $s->status,
                'progress' => (int) $s->history_sync_progress,
                'synced_conversations' => (int) $s->history_synced_conversations,
                'synced_messages' => (int) $s->history_synced_messages,
                'synced_at' => $s->history_synced_at,
                // A sync counts as live only while real chunks keep arriving —
                // last_activity_at is refreshed by ordinary incoming messages
                // and would pin the bar forever on a busy device.
                'syncing' => $s->history_sync_progress > 0
                    && $s->history_sync_progress < 100
                    && $s->history_sync_last_chunk_at
                    && $s->history_sync_last_chunk_at->gt(now()->subMinutes(5)),
            ]);

        return response()->json(['success' => true, 'devices' => $devices]);
    }

    /**
     * Delete device completely
     */
    public function deleteDevice($id)
    {
        $owner = $this->resolveOwner();
        $session = WhatsAppSession::where('user_id', $owner->id)->where('id', $id)->firstOrFail();

        $token = $session->session_token ?: (string) $session->id;
        try {
            $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/delete-session/{$token}");
        } catch (\Throwable $e) {}

        // Snapshot the device identity onto its conversations BEFORE the row
        // goes — the FK nulls session_id on delete (SET NULL), so the chat
        // history survives and the admin view can still name the device.
        WhatsAppConversation::where('session_id', $session->id)->update([
            'archived_device_name' => $session->device_name ?: ('ج' . $session->id),
            'archived_device_phone' => $session->phone_number,
        ]);

        $session->delete();

        return response()->json([
            'success' => true,
            'message' => 'تم حذف الجهاز بنجاح',
        ]);
    }

    /**
     * List Customer Service Agents
     */
    public function getAgents()
    {
        $owner = $this->resolveOwner();
        $agents = User::where('crm_parent_id', $owner->id)
            ->with('crmGroup:id,name')
            ->orderBy('id', 'desc')
            ->get();

        // Live open-chat load per agent — powers the transfer picker (full
        // agents are greyed out) and the owner's capacity overview.
        $activeCounts = WhatsAppConversation::whereIn('assigned_agent_id', $agents->pluck('id'))
            ->whereNull('resolved_at')
            ->selectRaw('assigned_agent_id, COUNT(*) AS c')
            ->groupBy('assigned_agent_id')
            ->pluck('c', 'assigned_agent_id');

        return response()->json([
            'success' => true,
            'agents' => $agents->map(function ($a) use ($activeCounts) {
                $active = (int) ($activeCounts[$a->id] ?? 0);
                return [
                    'id' => $a->id,
                    'name' => $a->name,
                    'email' => $a->email,
                    'status' => $a->status ?? 'active',
                    'assigned_sessions' => $a->crm_assigned_sessions ?? [],
                    'group_id' => $a->crm_group_id,
                    'group_name' => $a->crmGroup?->name,
                    'active_chats' => $active,
                    'max_active_chats' => $a->max_active_chats ?: self::MAX_ACTIVE_CHATS,
                    'is_full' => $active >= ($a->max_active_chats ?: self::MAX_ACTIVE_CHATS),
                    'created_at' => $a->created_at,
                ];
            }),
        ]);
    }

    /**
     * Add Customer Service Agent
     */
    public function createAgent(Request $request)
    {
        /** @var User $user */
        $user = Auth::user();
        if ($user->crm_role === 'agent') {
            return response()->json(['success' => false, 'message' => 'غير مصرح بإضافة أعضاء'], 403);
        }

        $owner = $this->resolveOwner();

        try {
            $this->subscriptionService->assertCanAddAgent($owner);
        } catch (\RuntimeException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'code' => 'AGENT_LIMIT_REACHED',
            ], 403);
        }

        $request->validate([
            'name' => 'required|string|max:100',
            'email' => 'required|email|unique:users,email',
            'password' => 'required|string|min:6',
            'assigned_sessions' => 'nullable|array',
            'group_id' => [
                'nullable',
                'integer',
                Rule::exists('crm_groups', 'id')->where('owner_id', $owner->id),
            ],
            'max_active_chats' => 'nullable|integer|min:1|max:500',
        ]);

        $agent = User::create([
            'name' => trim($request->name),
            'email' => strtolower(trim($request->email)),
            'password' => Hash::make($request->password),
            'crm_role' => 'agent',
            'crm_parent_id' => $owner->id,
            'crm_assigned_sessions' => $request->assigned_sessions ?? [],
            'crm_group_id' => $request->group_id,
            'max_active_chats' => $request->filled('max_active_chats') ? (int) $request->max_active_chats : null,
            'status' => 'active',
            'email_verified_at' => now(),
            'messages_balance' => 0,
        ]);

        return response()->json([
            'success' => true,
            'message' => 'تم إضافة عضو خدمة العملاء بنجاح',
            'agent' => [
                'id' => $agent->id,
                'name' => $agent->name,
                'email' => $agent->email,
                'assigned_sessions' => $agent->crm_assigned_sessions,
                'group_id' => $agent->crm_group_id,
                'group_name' => $agent->crmGroup?->name,
                'status' => $agent->status,
                'max_active_chats' => $agent->max_active_chats,
                'created_at' => $agent->created_at,
            ],
        ]);
    }

    /**
     * Update Customer Service Agent
     */
    public function updateAgent(Request $request, $id)
    {
        $owner = $this->resolveOwner();
        $agent = User::where('crm_parent_id', $owner->id)->where('id', $id)->firstOrFail();

        $request->validate([
            'name' => 'required|string|max:100',
            'email' => 'required|email|unique:users,email,' . $agent->id,
            'password' => 'nullable|string|min:6',
            'assigned_sessions' => 'nullable|array',
            'group_id' => [
                'nullable',
                'integer',
                Rule::exists('crm_groups', 'id')->where('owner_id', $owner->id),
            ],
            'status' => 'nullable|string|in:active,inactive',
            'max_active_chats' => 'nullable|integer|min:1|max:500',
        ]);

        $updateData = [
            'name' => trim($request->name),
            'email' => strtolower(trim($request->email)),
            'crm_assigned_sessions' => $request->assigned_sessions ?? [],
            'crm_group_id' => $request->group_id,
            'status' => $request->status ?? $agent->status ?? 'active',
            'max_active_chats' => $request->filled('max_active_chats') ? (int) $request->max_active_chats : null,
        ];

        if ($request->filled('password')) {
            $updateData['password'] = Hash::make($request->password);
        }

        $agent->update($updateData);

        return response()->json([
            'success' => true,
            'message' => 'تم تحديث بيانات العضو بنجاح',
            'agent' => [
                'id' => $agent->id,
                'name' => $agent->name,
                'email' => $agent->email,
                'assigned_sessions' => $agent->crm_assigned_sessions,
                'group_id' => $agent->crm_group_id,
                'group_name' => $agent->crmGroup?->name,
                'status' => $agent->status,
                'max_active_chats' => $agent->max_active_chats,
            ],
        ]);
    }

    /**
     * Delete Customer Service Agent
     */
    public function deleteAgent($id)
    {
        $owner = $this->resolveOwner();
        $agent = User::where('crm_parent_id', $owner->id)->where('id', $id)->firstOrFail();

        // Release any conversations held by the deleted agent so they return
        // to the queue instead of pointing at a deleted user ID ("مع موظف").
        $heldConvs = WhatsAppConversation::where('assigned_agent_id', $agent->id)->get();
        foreach ($heldConvs as $conv) {
            $conv->forceFill([
                'assigned_agent_id' => null,
                'assigned_at' => null,
                'transferred_by' => null,
                'transferred_at' => null,
            ])->save();
            $this->broadcastConversation($conv);
        }
        WhatsAppConversation::where('transferred_by', $agent->id)->update(['transferred_by' => null, 'transferred_at' => null]);
        WhatsAppConversation::where('last_outgoing_user_id', $agent->id)->update(['last_outgoing_user_id' => null]);
        WhatsAppConversation::where('resolved_by', $agent->id)->update(['resolved_by' => null]);

        try {
            $agent->tokens()->delete();
        } catch (\Throwable $ignored) {}
        $agent->delete();

        return response()->json([
            'success' => true,
            'message' => 'تم حذف العضو بنجاح',
        ]);
    }

    /**
     * Open (unresolved) conversations currently held by one agent — feeds the
     * owner's per-agent drawer on the team page.
     */
    public function agentConversations($id)
    {
        /** @var User $user */
        $user = Auth::user();
        if ($user->crm_role === 'agent') {
            return response()->json(['success' => false, 'message' => 'غير مصرح'], 403);
        }

        $owner = $this->resolveOwner();
        $agent = User::where('crm_parent_id', $owner->id)->where('id', $id)->firstOrFail();

        $conversations = WhatsAppConversation::with(['session:id,device_name,phone_number'])
            ->where('assigned_agent_id', $agent->id)
            ->whereNull('resolved_at')
            ->orderBy('last_message_at', 'desc')
            ->get([
                'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                'contact_username', 'contact_avatar', 'last_message', 'last_message_at',
                'unread_count', 'is_pinned', 'assigned_at', 'archived_at',
            ]);

        return response()->json([
            'success' => true,
            'agent' => ['id' => $agent->id, 'name' => $agent->name],
            'conversations' => $conversations,
        ]);
    }

    /**
     * Release every open conversation an agent is holding so they drop back
     * into the shared queue where any teammate can pick them up.
     */
    public function releaseAgentConversations($id)
    {
        /** @var User $user */
        $user = Auth::user();
        if ($user->crm_role === 'agent') {
            return response()->json(['success' => false, 'message' => 'غير مصرح'], 403);
        }

        $owner = $this->resolveOwner();
        $agent = User::where('crm_parent_id', $owner->id)->where('id', $id)->firstOrFail();

        // Resolved chats KEEP their assignment now (ownership survives the
        // resolve→reopen cycle), so a release must free those too — not just
        // the open ones.
        $held = WhatsAppConversation::where('assigned_agent_id', $agent->id)
            ->get();

        foreach ($held as $conv) {
            $conv->forceFill([
                'assigned_agent_id' => null,
                'assigned_at' => null,
                'transferred_by' => null,
                'transferred_at' => null,
            ])->save();
            $this->broadcastConversation($conv);
        }

        $this->audit('agent.release_conversations', [
            'agent_id' => $agent->id,
            'agent_name' => $agent->name,
            'released' => $held->count(),
        ]);

        return response()->json([
            'success' => true,
            'released' => $held->count(),
            'message' => 'تم فصل ' . $held->count() . ' محادثة وإرجاعها للمحادثات المتاحة',
        ]);
    }

    /**
     * Agent performance report: messages sent, conversations resolved/open,
     * average reply speed and customer ratings — per team member.
     */
    public function agentPerformance(Request $request)
    {
        /** @var User $user */
        $user = Auth::user();
        if ($user->crm_role === 'agent') {
            return response()->json(['success' => false, 'message' => 'غير مصرح'], 403);
        }

        $owner = $this->resolveOwner();

        [$from, $to] = match ($request->input('period', '30d')) {
            'today' => [now()->startOfDay(), now()->endOfDay()],
            '7d' => [now()->subDays(6)->startOfDay(), now()->endOfDay()],
            'all' => [null, null],
            default => [now()->subDays(29)->startOfDay(), now()->endOfDay()],
        };

        $agents = User::where('crm_parent_id', $owner->id)->with('crmGroup:id,name')->get();
        $members = $agents->concat([$owner]);
        $memberIds = $members->pluck('id');

        // CRM actions (who sent what) live in the audit log — messages
        // themselves only store the owner's user_id.
        $sends = \DB::table('crm_audit_logs')
            ->where('owner_id', $owner->id)
            ->whereIn('action', ['message.send', 'message.forward'])
            ->whereIn('actor_id', $memberIds)
            ->when($from, fn ($q) => $q->where('created_at', '>=', $from))
            ->when($to, fn ($q) => $q->where('created_at', '<=', $to))
            ->get(['actor_id', 'message_id', 'conversation_id', 'created_at']);

        $sentCounts = $sends->groupBy('actor_id')->map->count();
        $touchedCounts = $sends->groupBy('actor_id')
            ->map(fn ($g) => $g->pluck('conversation_id')->filter()->unique()->count());

        $lastActivity = \DB::table('crm_audit_logs')
            ->where('owner_id', $owner->id)
            ->whereIn('actor_id', $memberIds)
            ->when($from, fn ($q) => $q->where('created_at', '>=', $from))
            ->when($to, fn ($q) => $q->where('created_at', '<=', $to))
            ->selectRaw('actor_id, MAX(created_at) as last_at')
            ->groupBy('actor_id')
            ->pluck('last_at', 'actor_id');

        // Resolved conversations (completed) + ratings + claim→resolve time
        $resolved = WhatsAppConversation::whereIn('resolved_by', $memberIds)
            ->whereNotNull('resolved_at')
            ->when($from, fn ($q) => $q->where('resolved_at', '>=', $from))
            ->when($to, fn ($q) => $q->where('resolved_at', '<=', $to))
            ->get(['resolved_by', 'rating', 'handle_seconds']);
        $resolvedCounts = $resolved->groupBy('resolved_by')->map->count();
        $avgRatings = $resolved->filter(fn ($c) => $c->rating !== null)
            ->groupBy('resolved_by')
            ->map(fn ($g) => round($g->avg('rating'), 1));
        $avgHandles = $resolved->filter(fn ($c) => $c->handle_seconds !== null)
            ->groupBy('resolved_by')
            ->map(fn ($g) => (int) round($g->avg('handle_seconds')));

        // Handoffs — out = chats the member pushed away, in = pushed to them
        $transfers = \DB::table('crm_audit_logs')
            ->where('owner_id', $owner->id)
            ->where('action', 'conversation.transfer')
            ->when($from, fn ($q) => $q->where('created_at', '>=', $from))
            ->when($to, fn ($q) => $q->where('created_at', '<=', $to))
            ->get(['actor_id', 'meta']);
        $transfersOut = $transfers->groupBy('actor_id')->map->count();
        $transfersIn = $transfers
            ->groupBy(fn ($r) => (int) (json_decode($r->meta, true)['to_agent_id'] ?? 0))
            ->map->count();

        // Open (incomplete) conversations currently held by each member
        $openAssigned = WhatsAppConversation::whereIn('assigned_agent_id', $memberIds)
            ->whereNull('resolved_at')
            ->get(['assigned_agent_id', 'last_message_direction']);
        $openCounts = $openAssigned->groupBy('assigned_agent_id')->map->count();
        $awaitingCounts = $openAssigned->where('last_message_direction', 'incoming')
            ->groupBy('assigned_agent_id')->map->count();

        // Reply speed: for each audited outgoing message, diff against the
        // latest incoming message that preceded it in the same conversation.
        // Bounded to the 300 most recent sends to keep the report cheap.
        $rtSends = $sends->whereNotNull('message_id')->sortByDesc('created_at')->take(300);
        $sentMessages = WhatsAppMessage::whereIn('id', $rtSends->pluck('message_id')->unique())
            ->get(['id', 'conversation_id', 'created_at'])
            ->keyBy('id');

        $replyTimes = [];
        foreach ($rtSends as $send) {
            $msg = $sentMessages->get($send->message_id);
            if (!$msg || !$msg->conversation_id) {
                continue;
            }
            $prevIncoming = WhatsAppMessage::where('conversation_id', $msg->conversation_id)
                ->where('direction', 'incoming')
                ->where('id', '<', $msg->id)
                ->orderBy('id', 'desc')
                ->first(['created_at']);
            if (!$prevIncoming) {
                continue;
            }
            $delta = $msg->created_at->diffInSeconds($prevIncoming->created_at);
            if ($delta < 0 || $delta > 86400) {
                continue;
            }
            $replyTimes[$send->actor_id][] = $delta;
        }

        $data = $members->map(fn ($m) => [
            'id' => $m->id,
            'name' => $m->name,
            'email' => $m->email,
            'role' => $m->id === $owner->id ? 'owner' : 'agent',
            'group_name' => $m->crmGroup?->name,
            'status' => $m->status ?? 'active',
            'messages_sent' => $sentCounts[$m->id] ?? 0,
            'conversations_touched' => $touchedCounts[$m->id] ?? 0,
            'conversations_resolved' => $resolvedCounts[$m->id] ?? 0,
            'conversations_open' => $openCounts[$m->id] ?? 0,
            'awaiting_reply' => $awaitingCounts[$m->id] ?? 0,
            'avg_rating' => $avgRatings[$m->id] ?? null,
            'avg_response_seconds' => isset($replyTimes[$m->id])
                ? (int) round(array_sum($replyTimes[$m->id]) / count($replyTimes[$m->id]))
                : null,
            'response_samples' => count($replyTimes[$m->id] ?? []),
            'avg_handle_seconds' => $avgHandles[$m->id] ?? null,
            'transfers_in' => (int) ($transfersIn[$m->id] ?? 0),
            'transfers_out' => (int) ($transfersOut[$m->id] ?? 0),
            'last_activity_at' => $lastActivity[$m->id] ?? null,
        ])->sortByDesc('messages_sent')->values();

        return response()->json([
            'success' => true,
            'members' => $data,
            'totals' => [
                'messages_sent' => $data->sum('messages_sent'),
                'conversations_resolved' => $data->sum('conversations_resolved'),
                'conversations_open' => $data->sum('conversations_open'),
                'awaiting_reply' => $data->sum('awaiting_reply'),
                'transfers_in' => $data->sum('transfers_in'),
                'transfers_out' => $data->sum('transfers_out'),
                'avg_response_seconds' => ($all = $data->whereNotNull('avg_response_seconds'))->isNotEmpty()
                    ? (int) round($all->avg('avg_response_seconds'))
                    : null,
                'avg_rating' => ($rated = $data->whereNotNull('avg_rating'))->isNotEmpty()
                    ? round($rated->avg('avg_rating'), 1)
                    : null,
            ],
        ]);
    }

    /**
     * List CRM groups with their devices and member count
     */
    public function getGroups()
    {
        $owner = $this->resolveOwner();
        $groups = CrmGroup::where('owner_id', $owner->id)
            ->withCount('agents')
            ->orderBy('id')
            ->get();

        return response()->json([
            'success' => true,
            'groups' => $groups->map(function ($g) {
                return [
                    'id' => $g->id,
                    'name' => $g->name,
                    'session_ids' => $g->session_ids ?? [],
                    'agents_count' => $g->agents_count,
                    'created_at' => $g->created_at,
                ];
            }),
        ]);
    }

    /**
     * Create a CRM group (owner only)
     */
    public function createGroup(Request $request)
    {
        $owner = $this->resolveOwner();
        abort_if(Auth::user()->crm_role === 'agent', 403, 'غير مصرح بإدارة المجموعات');

        $data = $request->validate([
            'name' => 'required|string|max:100',
            'session_ids' => 'nullable|array',
            'session_ids.*' => [
                'integer',
                Rule::exists('whatsapp_sessions', 'id')->where('user_id', $owner->id),
            ],
        ]);

        $group = CrmGroup::create([
            'owner_id' => $owner->id,
            'name' => trim($data['name']),
            'session_ids' => $data['session_ids'] ?? [],
        ]);

        return response()->json([
            'success' => true,
            'message' => 'تم إنشاء المجموعة بنجاح',
            'group' => [
                'id' => $group->id,
                'name' => $group->name,
                'session_ids' => $group->session_ids,
                'agents_count' => 0,
            ],
        ]);
    }

    /**
     * Update a CRM group (owner only)
     */
    public function updateGroup(Request $request, $id)
    {
        $owner = $this->resolveOwner();
        abort_if(Auth::user()->crm_role === 'agent', 403, 'غير مصرح بإدارة المجموعات');

        $group = CrmGroup::where('owner_id', $owner->id)->findOrFail($id);

        $data = $request->validate([
            'name' => 'required|string|max:100',
            'session_ids' => 'nullable|array',
            'session_ids.*' => [
                'integer',
                Rule::exists('whatsapp_sessions', 'id')->where('user_id', $owner->id),
            ],
        ]);

        $group->update([
            'name' => trim($data['name']),
            'session_ids' => $data['session_ids'] ?? [],
        ]);

        return response()->json([
            'success' => true,
            'message' => 'تم تحديث المجموعة بنجاح',
            'group' => [
                'id' => $group->id,
                'name' => $group->name,
                'session_ids' => $group->session_ids,
                'agents_count' => $group->agents()->count(),
            ],
        ]);
    }

    /**
     * Delete a CRM group — member agents keep their per-agent sessions
     * and fall back to the default customer-service scope.
     */
    public function deleteGroup($id)
    {
        $owner = $this->resolveOwner();
        abort_if(Auth::user()->crm_role === 'agent', 403, 'غير مصرح بإدارة المجموعات');

        $group = CrmGroup::where('owner_id', $owner->id)->findOrFail($id);
        $group->delete(); // users.crm_group_id -> null via FK

        return response()->json([
            'success' => true,
            'message' => 'تم حذف المجموعة — الأعضاء رجعوا للوضع الافتراضي',
        ]);
    }

    /**
     * List Conversations with Device info
     */
    public function getConversations(Request $request)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();

        // Self-heal LID/PN twin conversations: sessions that still hold
        // @lid-keyed conversations get a throttled usync resolution pass so
        // duplicates collapse into their phone-number row as the user browses.
        // Runs on the queue — thousands of stored mappings + engine calls can
        // take tens of seconds and must never sit on the request path.
        $cronFlag = false;
        try {
            $cronFlag = Cache::add('lid_twin_cron', 1, 120);
        } catch (\Throwable $e) {
            // A deadlocked cache write must not take the chat list down.
        }
        if ($cronFlag) {
            dispatch(function () use ($allowedSessionIds) {
                $resolver = app(\App\Services\WhatsAppLidResolver::class);
                $lidSessions = WhatsAppSession::whereIn('id', $allowedSessionIds)
                    ->where('status', 'connected')
                    ->where(function ($q) {
                        $q->whereHas('conversations', fn ($c) => $c->where('contact_jid', 'like', '%@lid'))
                          ->orWhereHas('conversations', fn ($c) => $c->whereNull('contact_avatar'))
                          ->orWhereHas('conversations', fn ($c) => $c->whereNull('contact_username'))
                          ->orWhereHas('conversations', fn ($c) => $c->whereRaw(
                              \App\Services\WhatsAppLidResolver::EXPIRED_AVATAR_SQL, [time()]));
                    })
                    ->get();
                foreach ($lidSessions as $lidSession) {
                    $resolver->resolveSessionTwins($lidSession);
                    $resolver->fetchAvatars($lidSession);
                    $resolver->fetchUsernames($lidSession);
                }

                // Chats whose own device is offline can't reach the picture
                // IQ — let any connected session refresh their missing or
                // expired avatars instead, or they stay blank forever. The
                // fallback is global on purpose: owners whose only device is
                // disconnected still deserve healed avatars.
                $resolverSession = WhatsAppSession::whereIn('id', $allowedSessionIds)
                    ->where('status', 'connected')
                    ->whereNotNull('session_token')
                    ->first()
                    ?? WhatsAppSession::where('status', 'connected')
                        ->whereNotNull('session_token')
                        ->inRandomOrder()
                        ->first();
                if ($resolverSession) {
                    $offlineIds = WhatsAppSession::whereIn('id', $allowedSessionIds)
                        ->where('status', '!=', 'connected')
                        ->pluck('id')->all();
                    if ($offlineIds) {
                        $resolver->fetchAvatars($resolverSession, 80, $offlineIds);
                    }
                }
            });
        }

        // Stale unread badges: chats read on the phone long ago have no
        // surviving markChatAsRead mutation to replay — pull the phone's
        // per-chat unreadCount via on-demand history instead. Throttled per
        // session; the job caps and paces its own requests.
        try {
            $unreadSessions = WhatsAppSession::whereIn('id', $allowedSessionIds)
                ->where('status', 'connected')
                ->whereHas('conversations', fn ($c) => $c->where('unread_count', '>', 0))
                ->pluck('id');
            foreach ($unreadSessions as $sid) {
                if (Cache::add("unread_reconcile_{$sid}", 1, 600)) {
                    \App\Jobs\ReconcileSessionUnreadJob::dispatch($sid);
                }
            }
        } catch (\Throwable $e) {
            // Reconcile must never take the chat list down.
        }

        /** @var User $user */
        $user = Auth::user();

        $query = WhatsAppConversation::with([
                'session:id,device_name,phone_number',
                'assignedAgent:id,name',
                'resolvedBy:id,name',
                'lastOutgoingUser:id,name',
                'transferredBy:id,name',
            ])
            ->select('whatsapp_conversations.*')
            ->addSelect([
                // Server-side mirror of the app's local mute — lets other
                // devices + the push layer see it too. Matched by contact_jid
                // so a mute covers every session/LID twin row of the chat.
                'is_muted' => \DB::table('crm_conversation_mutes as m')
                    ->join('whatsapp_conversations as mc', 'mc.id', '=', 'm.conversation_id')
                    ->selectRaw('1')
                    ->whereColumn('mc.contact_jid', 'whatsapp_conversations.contact_jid')
                    ->where('m.user_id', $user->id)
                    ->where(fn ($q) => $q->whereNull('m.muted_until')->orWhere('m.muted_until', '>', now()))
                    ->limit(1),
                // Per-user "mark as unread" — same contact_jid twin coverage
                // as is_muted so a mark lands on whichever row is listed.
                'marked_unread' => \DB::table('crm_conversation_unread_marks as um')
                    ->join('whatsapp_conversations as umc', 'umc.id', '=', 'um.conversation_id')
                    ->selectRaw('1')
                    ->whereColumn('umc.contact_jid', 'whatsapp_conversations.contact_jid')
                    ->where('um.user_id', $user->id)
                    ->limit(1),
                // Per-user «تميّز بصورة» — picked image path; streamAvatar
                // serves it in place of contact_avatar for this user only.
                // Same contact_jid join so the flag lands on every twin row.
                'custom_avatar' => \DB::table('crm_conversation_custom_avatars as ca')
                    ->join('whatsapp_conversations as cac', 'cac.id', '=', 'ca.conversation_id')
                    ->select('ca.image_path')
                    ->whereColumn('cac.contact_jid', 'whatsapp_conversations.contact_jid')
                    ->where('ca.user_id', $user->id)
                    ->limit(1),
            ])
            ->whereIn('session_id', $allowedSessionIds);

        $scope = $request->input('scope');

        if ($user->crm_role === 'agent') {
            // Agents never see archived or completed (مكتمل) chats — and a
            // 1:1 chat claimed by a colleague is invisible to them entirely.
            // Only the unassigned pool, the agent's own chats, and
            // collaborative groups are listed; writing stays exclusive to
            // the holder via the claim lock. Search still spans resolved
            // threads and quiet history like an owner's — minus chats held
            // by teammates, since that's how an agent finds a chat to open
            // or forward to.
            $this->applyAgentVisibility($query, $user);
            if ($request->boolean('archived')) {
                $query->whereRaw('1 = 0');
            } elseif ($request->filled('search')) {
                // Global search — spans open AND resolved threads, 1:1 and
                // groups alike (groups are collaborative anyway): the active
                // tab's scope must not hide a matching chat.
                $query->whereNull('archived_at');
            } elseif ($scope === 'resolved') {
                // Chats this agent closed stay on their board until a fresh
                // customer message throws them back into the shared pool.
                $query->where('resolved_by', $user->id);
            } else {
                // The pool lists every open chat that isn't held by a
                // colleague — unclaimed threads plus the agent's own, never
                // gated on unread_count. A chat must stay listed even after
                // someone reads it (in the CRM, or straight from the phone's
                // WhatsApp via the message-read sync) or replies to it
                // outside the app; the claim decides who may reply, and the
                // moment a teammate claims a chat it vanishes from everyone
                // else's board. Completed (مكتمل) chats live in the resolved
                // tab only — a fresh customer message re-pools them via the
                // webhook clearing resolved_at.
                $query->whereNull('resolved_at')->whereNull('archived_at');

                $isGroupsScope = $scope === 'groups' || $request->boolean('groups_only');

                if ($isGroupsScope) {
                    // Groups are collaborative — every agent sees all of them,
                    // not just ones carrying unread traffic.
                    $query->where('contact_jid', 'like', '%@g.us');
                } else {
                    $query->where(function ($q) use ($request) {
                        $q->whereNull('contact_jid')
                          ->orWhere('contact_jid', 'not like', '%@g.us')
                          // A pinned chat always earns a seat on the main
                          // board — the pin is an explicit "keep on top"
                          // (same as WhatsApp), stronger than the
                          // chats/groups tab split.
                          ->orWhere('is_pinned', true);
                        if ($request->boolean('include_groups')) {
                            $q->orWhere('contact_jid', 'like', '%@g.us');
                        }
                    });

                    match ($scope) {
                        'mine' => $query->where('assigned_agent_id', $user->id),
                        'unassigned' => $query->whereNull('assigned_agent_id'),
                        'unread' => $this->applyUnreadFilter($query, $user),
                        'waiting' => $query->where('last_message_direction', 'incoming')
                            ->where('last_message_at', '>=', now()->subHours(24)),
                        'snoozed' => $query->where('snoozed_until', '>', now()),
                        default => null,
                    };
                }
            }

            if ($request->filled('session_id')) {
                $query->where('session_id', $request->session_id);
            }
            if ($request->boolean('unread_only')) {
                $this->applyUnreadFilter($query, $user);
            }
        } else {
            // Owners and admins keep full visibility across all conversations and tabs.
            if ($request->filled('search')) {
                // Global search — the active tab's scope (chats/groups/
                // resolved/lists…) must not hide a matching thread; only the
                // explicit device/unread filters and the archive drawer apply.
                if ($request->filled('session_id')) {
                    $query->where('session_id', $request->session_id);
                }
                if ($request->boolean('unread_only')) {
                    $this->applyUnreadFilter($query, $user);
                }
                $query->when($request->boolean('archived'), fn ($q) => $q->whereNotNull('archived_at'),
                     fn ($q) => $q->whereNull('archived_at'));
            } else {
                match ($scope) {
                    'chats' => $query->when(
                        !$request->boolean('include_groups'),
                        fn ($q) => $q->where(function ($w) {
                            $w->whereNull('contact_jid')
                              ->orWhere('contact_jid', 'not like', '%@g.us')
                              // Pinned threads surface on the main list —
                              // same rule the agent pool applies above.
                              ->orWhere('is_pinned', true);
                        })
                    // A pinned chat also survives its "مكتمل" state on the
                    // owner's board — it stays visible (with the resolved
                    // badge) instead of vanishing into the resolved tab.
                    )->where(fn ($q) => $q->whereNull('resolved_at')->orWhere('is_pinned', true)),
                    'groups' => $query->where('contact_jid', 'like', '%@g.us'),
                    'unassigned', 'available' => $query->whereNull('assigned_agent_id')->whereNull('resolved_at'),
                    'mine' => $query->where('assigned_agent_id', $user->id)->whereNull('resolved_at'),
                    'unread' => $this->applyUnreadFilter($query, $user),
                    'resolved' => $query->whereNotNull('resolved_at'),
                    // SLA view: chats whose last word is the customer's, oldest
                    // wait first — the ones burning the longest answer first.
                    // Capped at 24h: anything older is stale history, not work.
                    'waiting' => $query->whereNull('resolved_at')
                        ->where('last_message_direction', 'incoming')
                        ->whereNotNull('last_message_at')
                        ->where('last_message_at', '>=', now()->subHours(24)),
                    'snoozed' => $query->where('snoozed_until', '>', now()),
                    default => null,
                };

                if ($request->filled('session_id')) {
                    $query->where('session_id', $request->session_id);
                }

                if ($request->boolean('unread_only')) {
                    $this->applyUnreadFilter($query, $user);
                }

                if ($request->boolean('groups_only')) {
                    $query->where('contact_jid', 'like', '%@g.us');
                }

                // Archived chats live in their own drawer — hidden from every normal
                // tab, listed alone under ?archived=1.
                $query->when($request->boolean('archived'), fn ($q) => $q->whereNotNull('archived_at'),
                     fn ($q) => $q->whereNull('archived_at'));
            }
        }

        // Actively snoozed chats leave every normal tab until their timer
        // expires — they resurface on their own. The 'snoozed' scope lists
        // them, and search still reaches them so nobody loses a thread.
        if ($scope !== 'snoozed' && !$request->filled('search')) {
            $query->where(function ($q) {
                $q->whereNull('snoozed_until')
                  ->orWhere('snoozed_until', '<=', now());
            });
        }

        // Permanently cleared chats are invisible in EVERY scope (including
        // global search and archive/resolved drawers) until genuinely new
        // traffic crosses the clear watermark and starts the fresh thread.
        CrmConversationPrivacy::applyVisibleConversationScope($query);

        if ($request->filled('search')) {
            $search = trim($request->search);
            $query->where(function ($q) use ($search) {
                $q->where('contact_phone', 'like', "%{$search}%")
                  ->orWhere('contact_name', 'like', "%{$search}%")
                  ->orWhere('contact_username', 'like', "%{$search}%")
                  ->orWhere('last_message', 'like', "%{$search}%");
            });
        }

        $conversations = $query
            ->when($scope === 'waiting', fn ($q) => $q->orderBy('last_message_at', 'asc'))
            ->when($scope !== 'waiting', fn ($q) => $q->orderBy('is_pinned', 'desc'))
            // Pinned chats hold their PIN order, not activity order — a new
            // message must never move a pinned row from its slot (owner
            // request 2026-12-16). created_at covers legacy NULL pinned_at.
            ->when($scope !== 'waiting' && $scope !== 'snoozed', fn ($q) => $q->orderByRaw(
                'CASE WHEN is_pinned = 1 THEN COALESCE(pinned_at, created_at) ELSE last_message_at END DESC'
            )->orderBy('id', 'desc'))
            ->when($scope === 'snoozed', fn ($q) => $q->orderBy('snoozed_until', 'asc')->orderBy('last_message_at', 'desc'))
            ->paginate($request->input('per_page', 40));

        // Let mobile clients purge cold-start SQLite copies even when the
        // realtime clear event was missed while the app was killed. Only
        // still-inactive clears belong here — a thread with post-watermark
        // traffic is legitimately visible again and must not be purged.
        $clearedConversationIds = $this->inactiveClearedConversationIds(
            $allowedSessionIds,
            (int) $this->resolveOwnerFor($user)->id,
        );

        // Live "يكتب الآن…" flags for the mobile pollers.
        $typingMap = $this->typingMap((int) $this->resolveOwner()->id);
        foreach ($conversations->items() as $conv) {
            $conv->typing = isset($typingMap[$conv->id])
                ? ['by' => $typingMap[$conv->id]['by'] ?? null]
                : null;
        }

        // Typing flags only arrive for contacts whose presence the engine
        // subscribed to — batch-subscribe the visible page (debounced per
        // session) so list-level "يكتب…" works without opening each chat.
        $this->subscribePresenceBatch($conversations->items());

        return response()->json([
            'success' => true,
            'conversations' => $conversations->items(),
            'cleared_conversation_ids' => $clearedConversationIds,
            'pagination' => [
                'current_page' => $conversations->currentPage(),
                'last_page' => $conversations->lastPage(),
                'total' => $conversations->total(),
            ],
        ]);
    }

    /**
     * Get Thread Messages for a Conversation
     */
    public function getMessages(Request $request, $conversationId)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();

        $conversation = WhatsAppConversation::with(['session:id,device_name,phone_number'])
            ->whereIn('session_id', $allowedSessionIds)
            ->where('id', $conversationId)
            ->firstOrFail();

        if (CrmConversationPrivacy::isClearedInactive($conversation)) {
            return response()->json([
                'success' => false,
                'code' => 'CHAT_CLEARED',
                'message' => 'تم حذف هذه المحادثة من التطبيق',
            ], 404);
        }

        // A `peek` fetch (mobile background prefetch for instant chat opening)
        // must be side-effect free: no auto-claim, no unread reset, no read
        // receipts to WhatsApp. The real open omits it and keeps all of that.
        $peek = $request->boolean('peek');

        $caller = $request->user();

        // A chat held by a colleague is off the agent's board entirely —
        // the thread refuses to open too, not just the list. 423 mirrors
        // the send-time lock the clients already handle (the mobile boots
        // the viewer back to the list with the holder's name).
        if ($caller && ($locker = $this->conversationLocker($conversation, $caller))) {
            return $this->lockedResponse($locker);
        }

        // Same per-user «تميّز بصورة» marker the list payload carries — the
        // room header's avatar hash needs it or the picked picture would
        // stay behind a stale ?v= cache entry. Stamped (not a real column):
        // syncOriginal keeps it out of getDirty — otherwise the unread-clear /
        // claim / transfer-ack ->update() calls below try to persist it and
        // the whole endpoint 500s on "Unknown column 'custom_avatar'".
        if ($caller) {
            $conversation->custom_avatar = \DB::table('crm_conversation_custom_avatars as ca')
                ->join('whatsapp_conversations as cac', 'cac.id', '=', 'ca.conversation_id')
                ->where('ca.user_id', $caller->id)
                ->where('cac.contact_jid', $conversation->contact_jid)
                ->value('ca.image_path');
            $conversation->syncOriginalAttribute('custom_avatar');
        }

        if (!$peek && $caller && $caller->crm_role === 'agent') {
            // Auto-claim is limited to live unassigned chats: a resolved chat
            // must NOT silently reopen just because a stale poll or a second
            // tab refetches its messages — that made "مكتمل" bounce straight
            // back to "مع <agent>" seconds after finishing. Reopening a
            // completed chat is explicit only (claimConversation / transfer),
            // or implicit when a NEW customer message arrives (webhook clears
            // resolved_at, which puts it back in the unassigned pool).
            if (!$this->isGroupConv($conversation)
                && !$conversation->assigned_agent_id
                && !$conversation->resolved_at) {
                if ($err = $this->attemptClaim($conversation, $caller)) {
                    return $this->claimErrorResponse($err);
                }
            }
        }

        // Opening a chat clears the caller's manual unread mark too — same
        // rule the app applies to its local flag. Marks are per-user, so a
        // teammate opening the chat keeps their own mark untouched.
        if (!$peek && $caller) {
            \DB::table('crm_conversation_unread_marks')
                ->where('user_id', $caller->id)
                ->whereIn('conversation_id', function ($q) use ($conversation) {
                    $q->select('id')->from('whatsapp_conversations')
                        ->where('contact_jid', $conversation->contact_jid);
                })
                ->delete();
        }

        // Mark unread count to 0 when opened — and tell WhatsApp the messages
        // were read (blue ticks for the sender), fire-and-forget.
        if (!$peek && $conversation->unread_count > 0) {
            $conversation->update(['unread_count' => 0]);
            $this->sendReadReceipts($conversation);
            // Other open tabs/agents must see the badge clear too, not just
            // the tab that happened to open the chat.
            $this->broadcastConversation($conversation);
        }

        // Opening the chat reads it — reset the push-notification buffer so
        // the next message starts a fresh bundled notification.
        if (!$peek && $caller) {
            \App\Services\ExpoPushService::clearConversation($caller->id, $conversation->id);
        }

        // WhatsApp only pushes this contact's typing chatstate to devices
        // subscribed to their presence — subscribe on open (debounced) so
        // "يكتب الآن…" actually reaches the CRM.
        if (!$peek) {
            $this->subscribePresence($conversation);
        }

        $conversation->loadMissing([
            'assignedAgent:id,name',
            'resolvedBy:id,name',
            'lastOutgoingUser:id,name',
            'transferredBy:id,name',
        ]);

        // The "محولة من …" badge is acknowledged once the receiving agent
        // actually opens the chat.
        if ($conversation->transferred_by
            && $conversation->assigned_agent_id === $request->user()->id) {
            $conversation->update(['transferred_by' => null, 'transferred_at' => null]);
        }

        // Wrap the whole scope in ONE group: an ungrouped `A orWhere B` lets
        // later `where id` filters bind only to B (SQL AND before OR), which
        // silently broke before_id/after_id paging for conversation rows.
        $selfChat = $conversation->session?->phone_number
            && preg_replace('/\D/', '', (string) $conversation->contact_phone)
                === preg_replace('/\D/', '', (string) $conversation->session->phone_number);
        $isGroupChat = str_contains((string) $conversation->contact_jid, '@g.us');

        // Resolve twin private conversation ids + any legacy conversation_id=NULL
        // rows upfront so the main WhatsAppMessage query stays strictly on the
        // indexed (conversation_id, timestamp, id) path instead of scanning OR +
        // NOT EXISTS across the entire session.
        $convIds = [$conversation->id];
        if (!$selfChat && !$isGroupChat && $conversation->contact_phone) {
            $twinIds = WhatsAppConversation::where('session_id', $conversation->session_id)
                ->where('contact_phone', $conversation->contact_phone)
                ->where('id', '!=', $conversation->id)
                ->where(function ($cq) {
                    $cq->whereNull('contact_jid')
                        ->orWhere(function ($cq2) {
                            $cq2->where('contact_jid', 'not like', '%@g.us')
                                ->where('contact_jid', 'not like', '%@broadcast')
                                ->where('contact_jid', 'not like', '%@newsletter');
                        });
                })
                ->pluck('id')
                ->all();
            if ($twinIds) {
                $convIds = array_values(array_unique(array_merge($convIds, $twinIds)));
            }
        }

        $nullMsgIds = [];
        if ($conversation->contact_phone && !$isGroupChat) {
            $hasNulls = false;
            try {
                $hasNulls = Cache::remember(
                    "sess_has_null_conv_{$conversation->session_id}",
                    300,
                    fn () => WhatsAppMessage::where('session_id', $conversation->session_id)
                        ->whereNull('conversation_id')
                        ->exists()
                );
            } catch (\Throwable) {
                $hasNulls = false;
            }
            if ($hasNulls) {
                if ($selfChat) {
                    $selfForms = [
                        $conversation->contact_phone,
                        $conversation->contact_phone . '@s.whatsapp.net',
                    ];
                    $nullMsgIds = WhatsAppMessage::where('session_id', $conversation->session_id)
                        ->whereNull('conversation_id')
                        ->whereIn('from', $selfForms)
                        ->whereIn('to', $selfForms)
                        ->when($conversation->cleared_before, fn ($q) => $q->where('timestamp', '>=', $conversation->cleared_before))
                        ->pluck('id')
                        ->all();
                } else {
                    $fromNull = WhatsAppMessage::where('session_id', $conversation->session_id)
                        ->where('from', $conversation->contact_phone)
                        ->whereNull('conversation_id')
                        ->when($conversation->cleared_before, fn ($q) => $q->where('timestamp', '>=', $conversation->cleared_before))
                        ->pluck('id')
                        ->all();
                    $toNull = WhatsAppMessage::where('session_id', $conversation->session_id)
                        ->where('to', $conversation->contact_phone)
                        ->whereNull('conversation_id')
                        ->when($conversation->cleared_before, fn ($q) => $q->where('timestamp', '>=', $conversation->cleared_before))
                        ->pluck('id')
                        ->all();
                    $nullMsgIds = array_values(array_unique(array_merge($fromNull, $toNull)));
                }
            }
        }

        $query = WhatsAppMessage::with('sentBy:id,name')
            ->whereNull('crm_hidden_at');
        if ($nullMsgIds) {
            $query->where(function ($q) use ($convIds, $nullMsgIds) {
                $q->whereIn('conversation_id', $convIds)
                  ->orWhereIn('id', $nullMsgIds);
            });
        } elseif (count($convIds) === 1) {
            $query->where('conversation_id', $convIds[0]);
        } else {
            $query->whereIn('conversation_id', $convIds);
        }

        $hasMore = false;
        $hasNewer = false;
        $limit = min(max((int) $request->input('limit', 20), 1), 100);

        // Ordering is the (timestamp, id) tuple, NOT bare id: history-sync
        // chunks stream newest-first, so row ids can run opposite to real
        // message time. Cursors still arrive as ids — each resolves to its
        // row and is then compared as a tuple so paging tracks chronology.
        $cursorRow = fn (int $id) => (clone $query)->where('id', $id)->first();
        // '$dir': '<' strictly older, '>' strictly newer, '<=' / '>=' anchor-inclusive.
        $tupleCompare = function ($q, $row, string $dir) {
            $cmp = $dir[0];
            $eq = str_ends_with($dir, '=');
            $q->where(function ($w) use ($row, $cmp, $eq) {
                $w->where('timestamp', $cmp, $row->timestamp)
                  ->orWhere(function ($w2) use ($row, $cmp, $eq) {
                      $w2->where('timestamp', '=', $row->timestamp)
                         ->where('id', $eq ? $cmp . '=' : $cmp, $row->id);
                  });
            });
        };
        $asc = fn ($rows) => $rows->sortBy([['timestamp', 'asc'], ['id', 'asc']])->values();

        // Incremental poll: the chat poller passes the id of the newest row it
        // already holds so we only ship the delta instead of the whole thread.
        // With `limit` it becomes forward paging (scroll down after a date jump).
        if ($request->filled('after_id')) {
            $anchor = $cursorRow((int) $request->after_id);
            $forward = clone $query;
            if ($anchor && $anchor->timestamp) {
                $tupleCompare($forward, $anchor, '>');
            } else {
                $forward->where('id', '>', (int) $request->after_id);
            }
            $forward->orderBy('timestamp', 'asc')->orderBy('id', 'asc');
            if ($request->filled('limit')) {
                $rows = $forward->limit($limit + 1)->get();
                $hasNewer = $rows->count() > $limit;
                $messages = $rows->take($limit)->values();
                $hasMore = true; // anything after an after_id cursor has older rows
            } else {
                $messages = $forward->get();
            }
        } elseif ($request->filled('around_id')) {
            // Jump to a specific message (tapping a quoted reply): center the
            // window on it so it lands mid-screen and both directions stay
            // pageable.
            // reply_to_id stores the WA stanza id (3EB0…), numeric ids are DB
            // rows. Prefer this conversation's own row — duplicates of the
            // same contact exist under other conversation ids.
            $anchorRow = WhatsAppMessage::where('conversation_id', $conversation->id)
                ->where(function ($q) use ($request) {
                    $q->where('id', $request->around_id)
                      ->orWhere('message_id', $request->around_id);
                })
                ->first()
                ?? (clone $query)
                    ->where(function ($q) use ($request) {
                        $q->where('id', $request->around_id)
                          ->orWhere('message_id', $request->around_id);
                    })
                    ->first();
            if (!$anchorRow || !$anchorRow->timestamp) {
                return response()->json([
                    'success' => true,
                    'conversation' => $conversation,
                    'messages' => [],
                    'has_more' => false,
                    'has_newer' => true,
                ]);
            }
            $half = intdiv($limit, 2);

            $afterQ = clone $query;
            $tupleCompare($afterQ, $anchorRow, '>');
            $after = $afterQ->orderBy('timestamp', 'asc')->orderBy('id', 'asc')
                ->limit($half + 1)
                ->get();
            $hasNewer = $after->count() > $half;
            $takeAfter = $after->take($half);

            $beforeLimit = $limit - $takeAfter->count();
            $beforeQ = clone $query;
            $tupleCompare($beforeQ, $anchorRow, '<=');
            $before = $beforeQ->orderBy('timestamp', 'desc')->orderBy('id', 'desc')
                ->limit($beforeLimit + 1)
                ->get();
            $hasMore = $before->count() > $beforeLimit;
            $messages = $asc($before->take($beforeLimit))
                ->merge($takeAfter->values())
                ->values();
        } elseif ($request->filled('date')) {
            // Jump-to-date (WhatsApp calendar search): anchor on the first
            // message of the chosen day and page forward from there.
            try {
                $dayStart = \Illuminate\Support\Carbon::parse($request->date)->startOfDay();
            } catch (\Throwable) {
                return response()->json(['success' => false, 'message' => 'Invalid date'], 422);
            }

            $anchorRow = (clone $query)->where('timestamp', '>=', $dayStart)
                ->orderBy('timestamp', 'asc')
                ->orderBy('id', 'asc')
                ->first();

            if ($anchorRow) {
                $beforeQ = clone $query;
                $tupleCompare($beforeQ, $anchorRow, '<');
                $hasMore = $beforeQ->exists();
                $rowsQ = clone $query;
                $tupleCompare($rowsQ, $anchorRow, '>=');
                $rows = $rowsQ->orderBy('timestamp', 'asc')->orderBy('id', 'asc')
                    ->limit($limit + 1)
                    ->get();
                $hasNewer = $rows->count() > $limit;
                $messages = $rows->take($limit)->values();
            } else {
                // No messages on/after that day — land on the newest window.
                $rows = $query->orderBy('timestamp', 'desc')->orderBy('id', 'desc')->limit($limit + 1)->get();
                $hasMore = $rows->count() > $limit;
                $messages = $asc($rows->take($limit));
            }
        } else {
            // Sparse chat? Ask the phone for its older messages once per day —
            // results stream back through the whatsapp/history-sync webhook.
            $marker = "wa_hist_sync_conv_{$conversation->id}";
            try {
                $shouldSync = \Illuminate\Support\Facades\Cache::add($marker, true, now()->addDay())
                    && WhatsAppMessage::where('conversation_id', $conversation->id)->count() < 60;
            } catch (\Throwable $e) {
                $shouldSync = false; // deadlocked flag — try again next load
            }
            if ($shouldSync) {
                \App\Jobs\SyncConversationHistoryJob::dispatch($conversation->id);
            }

            // WhatsApp-style windowed paging: newest `limit` rows, and when the
            // client scrolls up it asks for `before_id` to page backwards.
            $rowsQ = clone $query;
            if ($request->filled('before_id')) {
                $anchor = $cursorRow((int) $request->before_id);
                if ($anchor && $anchor->timestamp) {
                    $tupleCompare($rowsQ, $anchor, '<');
                } else {
                    $rowsQ->where('id', '<', (int) $request->before_id);
                }
            }
            $rows = $rowsQ->orderBy('timestamp', 'desc')->orderBy('id', 'desc')
                ->limit($limit + 1)
                ->get();

            $hasMore = $rows->count() > $limit;
            $messages = $asc($rows->take($limit));
        }

        // Group chats: turn the bare sender number/LID stored in `from` into
        // a display name — the owner's saved contact name wins, then the
        // synced pushname, then the resolved phone number.
        if ($messages->isNotEmpty() && str_contains((string) $conversation->contact_jid, '@g.us')) {
            $this->labelGroupSenders($conversation, $messages);
        }
        if ($messages->isNotEmpty()) {
            $this->decorateMentions($conversation, $messages);
        }

        $typing = $this->typingMap((int) $conversation->user_id)[$conversation->id] ?? null;

        $clearedConversationIds = $this->inactiveClearedConversationIds(
            $allowedSessionIds,
            (int) $this->resolveOwnerFor($caller)->id,
        );

        return response()->json([
            'success' => true,
            'conversation' => $conversation,
            'cleared_conversation_ids' => $clearedConversationIds,
            'pinned' => $this->pinnedPreview($conversation),
            'typing' => $typing ? ['by' => $typing['by'] ?? null] : null,
            'messages' => $messages,
            'has_more' => $hasMore,
            'has_newer' => $hasNewer,
        ]);
    }

    /**
     * Attach `sender_name`/`sender_phone` to each incoming message of a
     * group conversation — saved contact book name first, then the stored
     * pushname, so the bubble never shows a bare LID like +161972259651825.
     */
    private function labelGroupSenders(WhatsAppConversation $conversation, \Illuminate\Support\Collection $messages): void
    {
        $incoming = $messages
            ->where('direction', 'incoming')
            ->filter(fn ($m) => !empty($m->from));
        if ($incoming->isEmpty()) {
            return;
        }

        // LID digits (usually 15+) resolve to a phone number via the lid→pn
        // table populated by history sync and live traffic.
        // Never resolve the group's own id — LID-era stanzas without a
        // participant attr used to land here with from = group JID, which
        // then "resolved" to a random contact via the lid table.
        $groupDigits = preg_replace('/\D/', '', (string) $conversation->contact_jid);
        $fromDigits = $incoming->pluck('from')
            ->map(fn ($f) => preg_replace('/\D/', '', (string) $f))
            ->filter(fn ($d) => $d !== $groupDigits && strlen($d) >= 5)
            ->unique()
            ->values();
        if ($fromDigits->isEmpty()) {
            $incoming->each(function ($m) use ($groupDigits) {
                if (preg_replace('/\D/', '', (string) $m->from) === $groupDigits) {
                    $m->sender_name = null;
                    $m->sender_phone = null;
                }
            });
            return;
        }
        $lidKeys = $fromDigits
            ->filter(fn ($d) => strlen($d) >= 15)
            ->map(fn ($d) => $d . '@lid')
            ->all();
        $lidToPn = $lidKeys
            ? DB::table('whatsapp_lid_mappings')->whereIn('lid', $lidKeys)->pluck('pn', 'lid')
            : collect();

        $resolved = $fromDigits->mapWithKeys(function ($d) use ($lidToPn) {
            $pn = $lidToPn[$d . '@lid'] ?? null;
            return [$d => $pn ? preg_replace('/\D/', '', (string) $pn) : $d];
        });

        $tails = $resolved->map(fn ($d) => substr($d, -10))->unique()->values()->all();
        $book = \App\Models\CrmContact::where('owner_id', $conversation->user_id)
            ->whereIn('phone_tail', $tails)
            ->pluck('name', 'phone_tail');

        $pushnames = $incoming
            ->filter(fn ($m) => !empty($m->sender_name) && preg_replace('/\D/', '', (string) $m->from) !== $groupDigits)
            ->groupBy('from')
            ->map(fn ($rows) => $rows->first()->sender_name);

        $incoming->each(function ($m) use ($groupDigits, $resolved, $book, $pushnames) {
            $digits = preg_replace('/\D/', '', (string) $m->from);
            if ($digits === $groupDigits) {
                $m->sender_name = null;
                $m->sender_phone = null;
                return;
            }
            $resolvedPhone = $resolved[$digits] ?? $digits;
            $bookName = $resolvedPhone ? ($book[substr($resolvedPhone, -10)] ?? null) : null;
            $name = $bookName ?: ($pushnames[$m->from] ?? $m->sender_name);
            // Bare diacritics (e.g. a stored pushname of just 'ْ') read as a
            // broken sender label — fall back to the phone number instead.
            if ($name && !preg_match('/[\p{L}\p{N}]/u', (string) $name)) {
                $name = null;
            }
            $m->sender_name = $name;
            $m->sender_phone = $resolvedPhone ?: null;
        });
    }

    /**
     * Attach `mentions` to messages that carry contextInfo.mentionedJid —
     * the body only has bare "@digits" tokens; here each JID resolves to
     * {jid, phone, name} so the bubble can render a readable chip.
     */
    private function decorateMentions(WhatsAppConversation $conversation, \Illuminate\Support\Collection $messages): void
    {
        $withMentions = $messages->filter(fn ($m) => !empty($m->mentioned_jids));
        if ($withMentions->isEmpty()) {
            return;
        }
        $jids = $withMentions->flatMap(fn ($m) => $m->mentioned_jids)
            ->map(fn ($j) => preg_replace('/:\d+@/', '@', (string) $j))
            ->filter()->unique()->values();
        $lidRows = DB::table('whatsapp_lid_mappings')
            ->whereIn('lid', $jids->all())
            ->orWhereIn('pn', $jids->all())
            ->get(['lid', 'pn']);
        $lidToPn = $lidRows->pluck('pn', 'lid');
        $pnToLid = $lidRows->pluck('lid', 'pn')->toArray();
        $names = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->whereIn('contact_jid', $jids->flatMap(fn ($j) => [$j, $pnToLid[$j] ?? null, $lidToPn[$j] ?? null])->filter()->unique()->values())
            ->pluck('contact_name', 'contact_jid');
        $tails = $jids->map(fn ($j) => substr(preg_replace('/\D/', '', $lidToPn[$j] ?? $j), -10))->filter()->unique()->values();
        $book = \App\Models\CrmContact::where('owner_id', $conversation->user_id)
            ->whereIn('phone_tail', $tails)
            ->pluck('name', 'phone_tail');

        $resolve = function (string $jid) use ($lidToPn, $pnToLid, $names, $book) {
            $pn = $lidToPn[$jid] ?? (str_ends_with($jid, '@s.whatsapp.net') ? $jid : null);
            $phone = $pn ? preg_replace('/\D/', '', explode('@', $pn)[0]) : null;
            $lid = $pnToLid[$jid] ?? null;
            // ->get() not [ ] — Collection::offsetGet throws on a missing key,
            // and a mentioned JID often has no conversation row at all.
            $name = $names->get($jid)
                ?? ($pn ? $names->get($pn) : null)
                ?? ($lid ? $names->get($lid) : null)
                ?? ($phone ? $book->get(substr($phone, -10)) : null);
            return ['jid' => $jid, 'phone' => $phone, 'name' => $name];
        };

        $withMentions->each(function ($m) use ($resolve) {
            $m->mentions = collect($m->mentioned_jids)
                ->map(fn ($j) => $resolve(preg_replace('/:\d+@/', '@', (string) $j)))
                ->values();
        });
    }

    /**
     * Sanitize a client-supplied mention JID list — proto.ContextInfo
     * mentionedJid accepts bare `digits@host` identifiers only.
     */
    private function sanitizeMentionJids(mixed $raw): array
    {
        if (!is_array($raw)) {
            return [];
        }
        return collect($raw)
            ->map(fn ($j) => trim((string) $j))
            ->map(fn ($j) => preg_replace('/:\d+@/', '@', $j))
            ->filter(fn ($j) => (bool) preg_match('/^\d{5,20}@(s\.whatsapp\.net|lid|g\.us)$/', $j))
            ->unique()->take(50)->values()->all();
    }

    /**
     * Idempotent send lookup — the app stamps every optimistic bubble with a
     * client_ref that survives retries, so a retry after a failed-looking
     * response (e.g. a 500 raised after the send already landed, like the
     * 2026-12-08 root-owned laravel.log incident) returns the ORIGINAL row
     * instead of double-sending the same content.
     */
    private function findClientRefDuplicate(WhatsAppConversation $conversation, ?string $clientRef): ?WhatsAppMessage
    {
        $ref = mb_substr(trim((string) $clientRef), 0, 80);
        if ($ref === '') {
            return null;
        }
        $existing = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->where('direction', 'outgoing')
            ->where('created_at', '>=', now()->subMinutes(15))
            ->where('payload->client_ref', $ref)
            ->latest('id')
            ->first();
        $existing?->loadMissing('sentBy:id,name');
        return $existing;
    }

    /** Persist the app's idempotency key on the stored row (best effort). */
    private function stampClientRef(?WhatsAppMessage $msg, ?string $clientRef): void
    {
        $ref = mb_substr(trim((string) $clientRef), 0, 80);
        if (!$msg || $ref === '') {
            return;
        }
        try {
            $msg->update(['payload' => array_merge($msg->payload ?? [], ['client_ref' => $ref])]);
        } catch (\Throwable $e) {
            // A dedupe nicety must never fail the send itself.
        }
    }

    /** Record an auditable CRM action (who did what, on which conversation). */
    private function audit(string $action, array $meta = [], ?int $conversationId = null, ?int $sessionId = null, ?int $messageId = null): void
    {
        try {
            $user = Auth::user();
            $owner = $this->resolveOwnerFor($user);
            \DB::table('crm_audit_logs')->insert([
                'owner_id' => $owner->id,
                'actor_id' => $user->id,
                'actor_name' => $user->name ?? $user->email,
                'action' => $action,
                'conversation_id' => $conversationId,
                'session_id' => $sessionId,
                'message_id' => $messageId,
                'meta' => json_encode($meta, JSON_UNESCAPED_UNICODE),
                'ip' => request()?->ip(),
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        } catch (\Throwable $e) {
            Log::debug('CRM audit write failed: ' . $e->getMessage());
        }
    }

    /**
     * Send WhatsApp read receipts for the unread incoming messages of a
     * conversation — runs in the background via the queue when available so
     * the HTTP response isn't delayed by the engine call.
     */
    private function sendReadReceipts(WhatsAppConversation $conversation): void
    {
        try {
            $session = $conversation->session;
            if (!$session || $session->status !== 'connected' || !$conversation->contact_jid) {
                return;
            }

            $ids = WhatsAppMessage::where('conversation_id', $conversation->id)
                ->where('direction', 'incoming')
                ->whereIn('status', [WhatsAppMessage::STATUS_SENT, WhatsAppMessage::STATUS_DELIVERED])
                ->whereNotNull('message_id')
                ->orderBy('id', 'desc')
                ->limit(50)
                ->pluck('message_id')
                ->filter()
                ->values()
                ->all();

            // Post even with an empty id list: the engine then skips the
            // tick-blueing receipts but still writes the markChatAsRead
            // app-state mutation, which is what clears the unread badge on
            // the owner's phone. Deferred until after the response is flushed
            // (php-fpm fastcgi_finish_request) — it's a second WA round-trip
            // and must not sit inside the send/read request path.
            $token = $session->session_token ?: (string) $session->id;
            $convId = $conversation->id;
            $chatJid = $conversation->contact_jid;
            $engineUrl = $this->engineUrl;
            $apiKey = $this->apiKey;
            defer(function () use ($engineUrl, $apiKey, $token, $chatJid, $ids, $convId) {
                try {
                    Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                        ->timeout(30)
                        ->post("{$engineUrl}/internal/messages/read", [
                            'sessionId' => $token,
                            'chatJid' => $chatJid,
                            'messageIds' => $ids,
                        ]);
                } catch (\Throwable $e) {
                    Log::debug("CRM read receipts failed for conversation {$convId}: " . $e->getMessage());
                }
            });
        } catch (\Throwable $e) {
            Log::debug("CRM read receipts failed for conversation {$conversation->id}: " . $e->getMessage());
        }
    }

    /**
     * Ask the engine to presence-subscribe to this conversation's contact —
     * WhatsApp only pushes typing chatstate stanzas to subscribed devices, so
     * without this "يكتب الآن…" never arrives. Debounced per conversation
     * (the engine also dedupes per jid for 90s) and deferred past the
     * response flush so it never sits in the request path.
     */
    private function subscribePresence(WhatsAppConversation $conversation): void
    {
        try {
            $session = $conversation->session;
            if (!$session || $session->status !== 'connected' || !$conversation->contact_jid) {
                return;
            }
            $jid = (string) $conversation->contact_jid;
            if (str_ends_with($jid, '@broadcast')) {
                return;
            }
            if (!Cache::add("crm_psub:{$conversation->id}", 1, 60)) {
                return; // subscribed recently — chat open polls fire every 4s
            }
            $jids = [$jid];
            // Migrated accounts may emit chatstate under the LID or the PN
            // form — subscribe to the twin too when we know it.
            $twin = DB::table('whatsapp_lid_mappings')
                ->when(str_ends_with($jid, '@lid'),
                    fn ($q) => $q->where('lid', $jid),
                    fn ($q) => $q->where('pn', $jid))
                ->first();
            if ($twin) {
                $jids[] = str_ends_with($jid, '@lid') ? $twin->pn : $twin->lid;
            }
            $token = $session->session_token ?: (string) $session->id;
            $engineUrl = $this->engineUrl;
            $apiKey = $this->apiKey;
            defer(function () use ($engineUrl, $apiKey, $token, $jids) {
                try {
                    Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                        ->timeout(10)
                        ->post("{$engineUrl}/internal/presence/subscribe", [
                            'sessionId' => $token,
                            'jids' => $jids,
                        ]);
                } catch (\Throwable $e) {
                    Log::debug('CRM presence subscribe failed: ' . $e->getMessage());
                }
            });
        } catch (\Throwable $e) {
            Log::debug('CRM presence subscribe failed: ' . $e->getMessage());
        }
    }

    /**
     * Batch presence-subscribe for a page of conversations (chat-list poll).
     * Grouped by session and debounced per session for 90s — matching the
     * engine's own per-jid dedupe window — so the 4s list poll only actually
     * touches the socket a couple of times per minute per device.
     */
    private function subscribePresenceBatch(array $conversations): void
    {
        try {
            $bySession = [];
            foreach ($conversations as $conv) {
                $jid = (string) ($conv->contact_jid ?? '');
                if (!$jid || str_ends_with($jid, '@broadcast')) {
                    continue;
                }
                $bySession[(int) $conv->session_id][] = $jid;
            }
            if (!$bySession) {
                return;
            }
            $sessions = WhatsAppSession::whereIn('id', array_keys($bySession))
                ->where('status', 'connected')
                ->get(['id', 'session_token']);
            $engineUrl = $this->engineUrl;
            $apiKey = $this->apiKey;
            foreach ($sessions as $session) {
                if (!Cache::add("crm_psub_batch:{$session->id}", 1, 90)) {
                    continue;
                }
                $jids = array_values(array_unique($bySession[$session->id] ?? []));
                if (!$jids) {
                    continue;
                }
                $token = $session->session_token ?: (string) $session->id;
                defer(function () use ($engineUrl, $apiKey, $token, $jids) {
                    try {
                        Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                            ->timeout(10)
                            ->post("{$engineUrl}/internal/presence/subscribe", [
                                'sessionId' => $token,
                                'jids' => array_slice($jids, 0, 20),
                            ]);
                    } catch (\Throwable $e) {
                        Log::debug('CRM presence batch subscribe failed: ' . $e->getMessage());
                    }
                });
            }
        } catch (\Throwable $e) {
            Log::debug('CRM presence batch subscribe failed: ' . $e->getMessage());
        }
    }

    /**
     * Start a new chat with a phone number
     */
    public function startConversation(Request $request)
    {
        $request->validate([
            'phone' => 'required|string',
            'session_id' => 'nullable|integer',
            'name' => 'nullable|string',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $sessionId = $request->session_id;

        if (!$sessionId || !in_array($sessionId, $allowedSessionIds)) {
            $connected = WhatsAppSession::whereIn('id', $allowedSessionIds)
                ->where('status', 'connected')
                ->first();
            if (!$connected) {
                return response()->json(['success' => false, 'message' => 'لا يوجد جهاز متصل حالياً لبدء المحادثة'], 400);
            }
            $sessionId = $connected->id;
        }

        $cleanPhone = preg_replace('/\D/', '', $request->phone);
        // The picker doubles as a name search — typing "dr marina" into the
        // phone box must not mint a conversation with an empty @s.whatsapp.net
        // JID: messages sent to it get acked by the engine yet reach nobody.
        if (strlen($cleanPhone) < 8) {
            return response()->json([
                'success' => false,
                'message' => 'اكتب رقم واتساب صحيح بالصيغة الدولية أو اختر جهة من القائمة',
            ], 422);
        }
        $owner = $this->resolveOwner();

        // One chat per number, whatever shape it was typed/stored in. The same
        // contact can already exist under a @lid JID, a PN JID, or a different
        // digit format (010.. / 0020.. / +20..) — matching on the last 10
        // national digits covers all of them. Exact matches win over the
        // tail fallback.
        $tail = substr($cleanPhone, -10);
        $conv = WhatsAppConversation::where('session_id', $sessionId)
            ->where('contact_jid', 'not like', '%@g.us')
            ->where(function ($q) use ($cleanPhone, $tail) {
                $q->where('contact_phone', $cleanPhone)
                  ->orWhere('contact_jid', "{$cleanPhone}@s.whatsapp.net")
                  ->orWhere('contact_jid', "{$cleanPhone}@lid")
                  ->orWhere(function ($q2) use ($tail) {
                      $q2->whereRaw("RIGHT(REGEXP_REPLACE(COALESCE(contact_phone,''), '[^0-9]', ''), 10) = ?", [$tail])
                         ->orWhereRaw("RIGHT(REGEXP_REPLACE(COALESCE(contact_jid,''), '[^0-9]', ''), 10) = ?", [$tail]);
                  });
            })
            ->orderByRaw("CASE WHEN contact_phone = ? OR contact_jid = ? THEN 0 ELSE 1 END", [$cleanPhone, "{$cleanPhone}@s.whatsapp.net"])
            ->first();

        if ($conv && CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json([
                'success' => false,
                'message' => 'تم حذف هذه المحادثة من التطبيق. انتظر رسالة جديدة من العميل لبدء محادثة جديدة.',
            ], 404);
        }

        if (!$conv) {
            // Local Egyptian mobile (01x xx xxx xxxx) → international form;
            // a 00-prefix is already an intl number without the +.
            $canonical = preg_replace('/^00/', '', $cleanPhone);
            if (strlen($canonical) === 11 && str_starts_with($canonical, '0')) {
                $canonical = '2' . $canonical;
            }
            $conv = WhatsAppConversation::create([
                'session_id' => $sessionId,
                'user_id' => $owner->id,
                'contact_jid' => $canonical . '@s.whatsapp.net',
                'contact_phone' => $canonical,
                'contact_name' => $request->name ?: ('+' . $canonical),
                'last_message_at' => now(),
            ]);
        } else {
            $updates = [];
            if ($request->filled('name') && (!$conv->contact_name || str_starts_with($conv->contact_name, '+'))) {
                $updates['contact_name'] = $request->name;
            }
            if (!$conv->last_message_at) $updates['last_message_at'] = now();
            if ($updates) $conv->update($updates);
        }

        if ($request->user() && $request->user()->crm_role === 'agent') {
            if ($locker = $this->conversationLocker($conv, $request->user())) {
                return $this->lockedResponse($locker);
            }
            if ($err = $this->attemptClaim($conv, $request->user())) {
                return $this->claimErrorResponse($err);
            }
        }

        $conv->load(['session:id,device_name,phone_number', 'assignedAgent:id,name']);

        return response()->json([
            'success' => true,
            'conversation' => $conv,
        ]);
    }

    /**
     * Create a real WhatsApp group — mirrors WhatsApp Web's "New group"
     * flow. The engine issues the w:g2 <create> stanza (participants),
     * then the follow-up settings stanzas: announcement (admins only send),
     * locked (admins only edit info), membership approval, disappearing
     * messages and the group picture.
     */
    public function createWhatsAppGroup(Request $request)
    {
        $request->validate([
            'subject' => 'required|string|max:128',
            'participants' => 'required|array|min:1|max:1024',
            'participants.*' => 'string|max:60',
            'session_id' => 'nullable|integer',
            'ephemeral' => 'nullable|integer|in:0,86400,604800,7776000',
            'announce_only' => 'nullable|boolean',
            'info_edit_admins_only' => 'nullable|boolean',
            'approval_mode' => 'nullable|boolean',
            'member_add_mode' => 'nullable|string|in:admin_add,all_member_add',
            'picture' => 'nullable|string|max:4000000',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $sessionId = $request->session_id;

        if (!$sessionId || !in_array($sessionId, $allowedSessionIds)) {
            $connected = WhatsAppSession::whereIn('id', $allowedSessionIds)
                ->where('status', 'connected')
                ->first();
            if (!$connected) {
                return response()->json(['success' => false, 'message' => 'لا يوجد جهاز متصل حالياً لإنشاء الجروب'], 400);
            }
            $sessionId = $connected->id;
        }

        $session = WhatsAppSession::find($sessionId);
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً بالواتساب'], 400);
        }

        $owner = $this->resolveOwner();
        $token = $session->session_token ?: (string) $session->id;

        // Normalize members: LID JIDs resolve to PN form when a mapping is
        // known (group adds work best on phone numbers), PN/digit forms go
        // through as-is — WhatsApp reports per-member failures anyway.
        $lidToPn = DB::table('whatsapp_lid_mappings')->pluck('pn', 'lid')->toArray();
        $participants = collect($request->participants)->map(function ($p) use ($lidToPn) {
            $p = trim((string) $p);
            if (str_ends_with($p, '@lid')) {
                return $lidToPn[$p] ?? $p;
            }
            if (str_contains($p, '@')) {
                return $p;
            }
            $digits = preg_replace('/\D/', '', $p);
            return $digits ? $digits . '@s.whatsapp.net' : null;
        })->filter()->unique()->values()->all();

        if (!count($participants)) {
            return response()->json(['success' => false, 'message' => 'أضف عضو واحد على الأقل'], 422);
        }

        $payload = [
            'sessionId' => $token,
            'subject' => trim($request->subject),
            'participants' => $participants,
            'ephemeral' => (int) $request->input('ephemeral', 0),
            'announceOnly' => $request->boolean('announce_only'),
            'infoEditAdminsOnly' => $request->boolean('info_edit_admins_only'),
            'approvalMode' => $request->boolean('approval_mode'),
        ];
        if ($request->filled('member_add_mode')) {
            $payload['memberAddMode'] = $request->member_add_mode;
        }
        if ($request->filled('picture')) {
            $payload['picture'] = $request->picture;
        }

        try {
            $res = $this->engineClient()->timeout(60)->post("{$this->engineUrl}/internal/group/create", $payload);
            $data = $res->json();
            if (!$res->successful() || !($data['success'] ?? false) || empty($data['jid'])) {
                return response()->json([
                    'success' => false,
                    'message' => 'فشل إنشاء الجروب: ' . ($data['message'] ?? ('HTTP ' . $res->status())),
                ], 502);
            }
        } catch (\Throwable $e) {
            Log::error("CRM createWhatsAppGroup engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل إنشاء الجروب: ' . $e->getMessage()], 500);
        }

        $gid = (string) $data['jid'];
        // Bare-digit group ids get the domain appended — every group
        // check downstream (isGroupConv, members panel) keys off @g.us.
        if (!str_contains($gid, '@')) {
            $gid .= '@g.us';
        }
        $subject = trim($request->subject);

        $conversation = WhatsAppConversation::where('session_id', $sessionId)
            ->where('contact_jid', $gid)
            ->first();
        if (!$conversation) {
            $conversation = WhatsAppConversation::create([
                'session_id' => $sessionId,
                'user_id' => $owner->id,
                'contact_jid' => $gid,
                'contact_phone' => preg_replace('/\D/', '', explode('@', $gid)[0]),
                'contact_name' => $data['group']['subject'] ?? $subject,
                'last_message_at' => now(),
            ]);
        } elseif (!$conversation->contact_name) {
            $conversation->update(['contact_name' => $subject]);
        }

        // The create-notification stanza the phone echoes back can take a
        // moment; pull the avatar + subject once it settles. Best-effort —
        // the nightly avatar resolver covers anything missed here.
        try {
            $pr = $this->engineClient()->post("{$this->engineUrl}/internal/picture/resolve", [
                'sessionId' => $token,
                'jids' => [$gid],
            ]);
            $pic = $pr->json('pictures.' . $gid);
            if ($pic && !$conversation->contact_avatar) {
                $conversation->update(['contact_avatar' => $pic]);
            }
        } catch (\Throwable $e) { /* best effort */ }

        $conversation->load('session:id,device_name,phone_number');
        $this->broadcastConversation($conversation);
        $this->audit('group.create', ['gid' => $gid, 'subject' => mb_substr($subject, 0, 120)], $conversation->id, $sessionId);

        return response()->json([
            'success' => true,
            'conversation' => $conversation,
            'jid' => $gid,
            'participants' => $data['group']['participants'] ?? [],
            'warnings' => $data['warnings'] ?? [],
        ]);
    }

    /**
     * Update an existing WhatsApp group — subject, picture and the
     * settings toggles (announcement / locked / approval / disappearing).
     * Mirrors WhatsApp Web's group-info edit actions.
     */
    public function updateWhatsAppGroup(Request $request, $id)
    {
        $request->validate([
            'subject' => 'nullable|string|max:128',
            'ephemeral' => 'nullable|integer|in:0,86400,604800,7776000',
            'announce_only' => 'nullable|boolean',
            'info_edit_admins_only' => 'nullable|boolean',
            'approval_mode' => 'nullable|boolean',
            'member_add_mode' => 'nullable|string|in:admin_add,all_member_add',
            'picture' => 'nullable|string|max:4000000',
        ]);

        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();

        if (!str_ends_with((string) $conversation->contact_jid, '@g.us')) {
            return response()->json(['success' => false, 'message' => 'دي مش محادثة جروب'], 422);
        }
        $session = $conversation->session;
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
        }

        $token = $session->session_token ?: (string) $session->id;
        $payload = ['sessionId' => $token, 'jid' => $conversation->contact_jid];
        if ($request->filled('subject')) $payload['subject'] = trim($request->subject);
        if ($request->has('announce_only')) $payload['announceOnly'] = $request->boolean('announce_only');
        if ($request->has('info_edit_admins_only')) $payload['infoEditAdminsOnly'] = $request->boolean('info_edit_admins_only');
        if ($request->has('approval_mode')) $payload['approvalMode'] = $request->boolean('approval_mode');
        if ($request->filled('member_add_mode')) $payload['memberAddMode'] = $request->member_add_mode;
        if ($request->has('ephemeral')) $payload['ephemeral'] = (int) $request->input('ephemeral');
        if ($request->filled('picture')) $payload['picture'] = $request->picture;

        try {
            $res = $this->engineClient()->timeout(60)->post("{$this->engineUrl}/internal/group/update", $payload);
            $data = $res->json();
            if (!$res->successful() || !($data['success'] ?? false)) {
                return response()->json([
                    'success' => false,
                    'message' => 'فشل تحديث الجروب: ' . ($data['message'] ?? ('HTTP ' . $res->status())),
                ], 502);
            }
        } catch (\Throwable $e) {
            Log::error("CRM updateWhatsAppGroup engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل تحديث الجروب: ' . $e->getMessage()], 500);
        }

        if ($request->filled('subject')) {
            $conversation->update(['contact_name' => trim($request->subject)]);
        }
        if ($request->filled('picture')) {
            try {
                $pr = $this->engineClient()->post("{$this->engineUrl}/internal/picture/resolve", [
                    'sessionId' => $token,
                    'jids' => [$conversation->contact_jid],
                ]);
                $pic = $pr->json('pictures.' . $conversation->contact_jid);
                if ($pic) $conversation->update(['contact_avatar' => $pic]);
            } catch (\Throwable $e) { /* best effort */ }
        }

        $this->broadcastConversation($conversation);
        $this->audit('group.update', ['jid' => $conversation->contact_jid, 'applied' => $data['applied'] ?? []], $conversation->id, $session->id);

        return response()->json([
            'success' => true,
            'conversation' => $conversation->fresh('session:id,device_name,phone_number'),
            'applied' => $data['applied'] ?? [],
            'warnings' => $data['warnings'] ?? [],
        ]);
    }

    /**
     * Send text message in CRM chat
     */
    /**
     * Build a proto.ContextInfo quote payload for the engine from a stored
     * message. participant = the quoted message's author JID.
     */
    /**
     * Routable send JID for a conversation. The raw chat JID wins — @lid
     * contacts cannot be addressed by digits. PN↔LID fan-out for LID-
     * migrated accounts happens inside the engine (sendWAMessage encrypts
     * for both identities; revoke/reaction keys are sent per form).
     */
    private function resolveDestJid(WhatsAppConversation $conv): string
    {
        return $conv->contact_jid && str_contains($conv->contact_jid, '@')
            ? $conv->contact_jid
            : ($conv->contact_phone ?: preg_replace('/@.*$/', '', (string) $conv->contact_jid));
    }

    private function buildReplyTo(WhatsAppMessage $quoted, WhatsAppSession $session, WhatsAppConversation $conversation): array
    {
        // Quote resolution on the phone matches (stanzaId, participant,
        // remoteJid) against the stored MessageKey — the wire identity, not
        // the CRM row's JID. LID-migrated contacts are keyed under their
        // @lid on the phone even though contact_jid keeps the PN form, and
        // our own sends in a LID-keyed chat are authored under our LID.
        $remoteJid = $conversation->contact_jid;
        if (str_ends_with((string) $remoteJid, '@s.whatsapp.net')) {
            $remoteJid = \Illuminate\Support\Facades\DB::table('whatsapp_lid_mappings')
                ->where('pn', $remoteJid)->value('lid') ?: $remoteJid;
        }
        $isGroup = str_ends_with((string) $remoteJid, '@g.us');
        $isLidKeyed = $isGroup || str_ends_with((string) $remoteJid, '@lid');
        if ($quoted->direction === 'outgoing') {
            $ownPn = preg_replace('/\D/', '', (string) $session->phone_number);
            $ownLid = $isLidKeyed
                ? \Illuminate\Support\Facades\DB::table('whatsapp_lid_mappings')
                    ->where('pn', $ownPn . '@s.whatsapp.net')->value('lid')
                : null;
            $participant = $ownLid ?: $ownPn . '@s.whatsapp.net';
        } elseif ($isGroup) {
            // Incoming group message — the author is the individual sender,
            // not the group. `from` stores digits; ≥15 chars is a LID.
            $digits = preg_replace('/\D/', '', (string) $quoted->from);
            $participant = $digits
                ? $digits . (strlen($digits) >= 15 ? '@lid' : '@s.whatsapp.net')
                : $remoteJid;
        } else {
            // Incoming 1:1 — the author is the remote party itself, already
            // in wire form on $remoteJid (PN or LID).
            $participant = $remoteJid;
        }

        $text = (string) ($quoted->message ?? '');
        $quotedMessage = match ($quoted->message_type) {
            'image', 'sticker' => ['imageMessage' => ['caption' => $text, 'mimetype' => $quoted->media_mime_type ?: 'image/jpeg']],
            'video' => ['videoMessage' => ['caption' => $text, 'mimetype' => $quoted->media_mime_type ?: 'video/mp4']],
            'audio', 'voice' => ['audioMessage' => ['mimetype' => $quoted->media_mime_type ?: 'audio/ogg; codecs=opus', 'ptt' => $quoted->message_type === 'voice']],
            'document' => ['documentMessage' => ['fileName' => $quoted->media_meta['fileName'] ?? 'document', 'mimetype' => $quoted->media_mime_type ?: 'application/octet-stream']],
            'location' => ['locationMessage' => ['name' => $text]],
            'contact' => ['contactMessage' => ['displayName' => $text]],
            default => ['conversation' => $text],
        };

        return [
            'stanzaId' => $quoted->message_id,
            'participant' => $participant,
            'remoteJid' => $remoteJid,
            'quotedMessage' => $quotedMessage,
        ];
    }

    private function findQuotedMessage(WhatsAppConversation $conversation, ?string $replyToId): ?WhatsAppMessage
    {
        if (!$replyToId) {
            return null;
        }
        return WhatsAppMessage::where('conversation_id', $conversation->id)
            ->whereNull('crm_hidden_at')
            ->where(function ($q) use ($replyToId) {
                $q->where('message_id', $replyToId)->orWhere('id', $replyToId);
            })
            ->first();
    }

    public function sendMessage(Request $request)
    {
        try {
            $request->validate([
            'conversation_id' => 'required|integer',
            'message' => 'required|string',
            'session_id' => 'nullable|integer',
            // no |string — older app builds send the numeric row id here;
            // findQuotedMessage() already resolves both id and message_id.
            'reply_to_id' => 'nullable',
            'mentions' => 'nullable|array|max:50',
            'mentions.*' => 'string|max:64',
            ]);
        } catch (\Illuminate\Validation\ValidationException $e) {
            Log::warning('sendMessage 422', ['errors' => $e->errors(), 'input' => $request->except(['file','media','content'])]);
            throw $e;
        }

        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $request->conversation_id)
            ->firstOrFail();

        if (CrmConversationPrivacy::isClearedInactive($conversation)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }

        if ($locker = $this->conversationLocker($conversation, $request->user())) {
            return $this->lockedResponse($locker);
        }

        // First reply claims the chat — and enforces the per-agent cap —
        // BEFORE the engine call so a full agent can't sneak in a 6th chat.
        if ($err = $this->attemptClaim($conversation, $request->user())) {
            return $this->claimErrorResponse($err);
        }

        $owner = $this->resolveOwner();
        try {
            $this->subscriptionService->assertCanSendMessage($owner);
        } catch (\RuntimeException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'code' => 'MESSAGE_LIMIT_REACHED',
            ], 403);
        }

        $session = $conversation->session;
        if ($request->filled('session_id') && in_array($request->session_id, $allowedSessionIds)) {
            $session = WhatsAppSession::find($request->session_id) ?: $session;
        }

        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً بالواتساب'], 400);
        }

        $token = $session->session_token ?: (string) $session->id;
        // Prefer the raw chat JID — @lid contacts cannot be addressed by digits.
        $dest = $this->resolveDestJid($conversation);
        // A JID with an empty user part ("@s.whatsapp.net") would get acked by
        // the engine yet reach nobody — refuse instead of a phantom 'sent'.
        // Group jids (NNNN-NNNN@g.us) have hyphens in the user part, so test
        // for ANY non-empty user@ form, not digits only.
        if (!preg_match('/^[^@]+@[^@]+$/', (string) $dest)) {
            return response()->json(['success' => false, 'message' => 'عنوان المحادثة غير صالح — لا يمكن الإرسال'], 422);
        }
        $text = trim($request->message);
        $mentions = $this->sanitizeMentionJids($request->input('mentions'));

        $clientRef = is_scalar($request->input('client_ref')) ? trim((string) $request->input('client_ref')) : '';
        $idemKey = $clientRef !== ''
            ? 'cref_' . mb_substr($clientRef, 0, 80)
            : 'crm_' . (string) Str::uuid();
        $reconciler = app(WhatsAppEngineReconciler::class);

        $existing = WhatsAppMessage::where('session_id', $session->id)
            ->where('idempotency_key', $idemKey)
            ->first()
            ?? ($clientRef !== '' ? $this->findClientRefDuplicate($conversation, $clientRef) : null);

        if ($existing) {
            $state = $reconciler->reconcile($existing, 'crm_sync');
            $existingFresh = $existing->fresh('sentBy:id,name') ?? $existing;
            if ($state === 'already_sent') {
                return response()->json(['success' => true, 'message' => $existingFresh, 'deduped' => true]);
            }
            if ($state === 'in_flight') {
                return response()->json([
                    'success' => false,
                    'code' => 'DUPLICATE_IN_FLIGHT',
                    'message' => 'الرسالة قيد الإرسال بالفعل',
                    'message_row' => $existingFresh,
                ], 409);
            }
        }

        $replyToId = is_scalar($request->reply_to_id) ? (string) $request->reply_to_id : null;
        $quoted = $this->findQuotedMessage($conversation, $replyToId);

        // Outbox row persisted BEFORE calling the engine so webhook races,
        // timeouts, and retries always reconcile onto one authoritative record.
        $msgRecord = $existing;
        if (!$msgRecord) {
            try {
                $msgRecord = WhatsAppMessage::create([
                    'user_id' => $conversation->user_id,
                    'sent_by_user_id' => $request->user()->id,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'from' => $session->phone_number,
                    'to' => $dest,
                    'message' => $text,
                    'message_type' => 'text',
                    'message_id' => null,
                    'idempotency_key' => $idemKey,
                    'direction' => 'outgoing',
                    'origin' => WhatsAppMessage::ORIGIN_CRM_HUMAN,
                    'status' => WhatsAppMessage::STATUS_PENDING,
                    'reply_to_id' => $replyToId,
                    'mentioned_jids' => $mentions ? array_values($mentions) : null,
                    'payload' => $clientRef !== '' ? ['client_ref' => mb_substr($clientRef, 0, 80)] : null,
                    'sent_at' => now(),
                    'timestamp' => now(),
                ]);
            } catch (QueryException $qe) {
                $msgRecord = WhatsAppMessage::where('session_id', $session->id)
                    ->where('idempotency_key', $idemKey)
                    ->first();
                if (!$msgRecord) {
                    throw $qe;
                }
                $state = $reconciler->reconcile($msgRecord, 'crm_sync');
                $msgFresh = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                if ($state === 'already_sent') {
                    return response()->json(['success' => true, 'message' => $msgFresh, 'deduped' => true]);
                }
                if ($state === 'in_flight') {
                    return response()->json([
                        'success' => false,
                        'code' => 'DUPLICATE_IN_FLIGHT',
                        'message' => 'الرسالة قيد الإرسال بالفعل',
                        'message_row' => $msgFresh,
                    ], 409);
                }
            }
        } else {
            $msgRecord->update([
                'status' => WhatsAppMessage::STATUS_PENDING,
                'error_message' => null,
                'idempotency_key' => $msgRecord->idempotency_key ?: $idemKey,
                'origin' => $msgRecord->origin ?: WhatsAppMessage::ORIGIN_CRM_HUMAN,
            ]);
            $idemKey = $msgRecord->idempotency_key;
        }

        $attempt = WhatsAppSendAttempt::start($msgRecord->id, 'crm_sync', $idemKey);

        try {
            $payload = [
                'sessionId' => $token,
                'to' => $dest,
                'message' => $text,
                'type' => 'text',
                'clientMessageId' => $idemKey,
                ...$this->peerLidParams($dest),
            ];
            if ($mentions) {
                $payload['mentions'] = $mentions;
            }
            if ($quoted && $quoted->message_id) {
                $payload['replyTo'] = $this->buildReplyTo($quoted, $session, $conversation);
            }

            $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-message", $payload);
            $engineData = $res->json();

            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $err = (string) ($engineData['message'] ?? ('HTTP ' . $res->status()));
                $errCode = is_array($engineData) ? ($engineData['code'] ?? null) : null;
                $kind = WhatsAppEngineReconciler::classifyResponse($res);

                if ($kind === 'in_flight') {
                    $attempt?->finish('in_flight', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    return response()->json([
                        'success' => false,
                        'code' => 'DUPLICATE_IN_FLIGHT',
                        'message' => 'الرسالة قيد الإرسال بالفعل',
                        'message_row' => $msgRecord->fresh('sentBy:id,name') ?? $msgRecord,
                    ], 409);
                }

                if ($kind === 'ambiguous') {
                    if ($reconciler->reconcile($msgRecord, 'crm_sync') === 'already_sent') {
                        $msgRecord = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                        $attempt?->finish('deduped', ['http_status' => $res->status(), 'external_message_id' => $msgRecord->message_id]);
                        return response()->json(['success' => true, 'message' => $msgRecord, 'deduped' => true]);
                    }
                    $msgRecord->update([
                        'status' => WhatsAppMessage::STATUS_AMBIGUOUS,
                        'error_message' => 'انتهت مهلة الانتظار — جاري التحقق من الإرسال',
                    ]);
                    $reconciler->syncConversationAndBroadcast($msgRecord);
                    $attempt?->finish('ambiguous', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    return response()->json([
                        'success' => false,
                        'code' => 'SEND_AMBIGUOUS',
                        'message' => 'انتهت مهلة الاستجابة من الواتساب — جاري التأكد قبل إعادة الإرسال',
                        'message_row' => $msgRecord->fresh('sentBy:id,name') ?? $msgRecord,
                    ], 504);
                }

                Log::warning("CRM sendMessage engine rejected [{$res->status()}] ({$errCode}): {$err}");
                if ($this->maybeScheduleMessageRetry($msgRecord, $res, $err, $errCode, 'crm_sync')) {
                    $attempt?->finish('failed_transient', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    $fresh = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                    return response()->json([
                        'success' => true,
                        'queued' => true,
                        'message' => $fresh,
                        'message_row' => $fresh,
                    ]);
                }
                $msgRecord->update([
                    'status' => WhatsAppMessage::STATUS_FAILED,
                    'failed_at' => now(),
                    'error_message' => mb_substr($err, 0, 500),
                ]);
                $reconciler->syncConversationAndBroadcast($msgRecord);
                $attempt?->finish($kind === 'transient' ? 'failed_transient' : 'failed_definite', [
                    'http_status' => $res->status(),
                    'error_code' => $errCode,
                    'error_message' => $err,
                ]);
                return response()->json([
                    'success' => false,
                    'code' => $errCode ?: 'SEND_FAILED',
                    'message' => 'فشل إرسال الرسالة: ' . $err,
                    'message_row' => $msgRecord->fresh('sentBy:id,name') ?? $msgRecord,
                ], 502);
            }

            $messageId = $engineData['messageId'] ?? ('out_' . uniqid());
            $msgRecord = $reconciler->promoteSentRow($msgRecord, $messageId, array_filter([
                'conversation_id' => $conversation->id,
                'sent_by_user_id' => $request->user()->id,
                'origin' => WhatsAppMessage::ORIGIN_CRM_HUMAN,
                'idempotency_key' => $idemKey,
                'reply_to_id' => $replyToId,
                'mentioned_jids' => !empty($payload['mentions']) ? array_values($payload['mentions']) : null,
            ], fn ($v) => $v !== null && $v !== ''));
            $attempt?->finish(!empty($engineData['deduped']) ? 'deduped' : 'accepted', [
                'http_status' => $res->status(),
                'external_message_id' => $msgRecord->message_id,
            ]);

            $msgRecord?->loadMissing('sentBy:id,name');
            $this->stampClientRef($msgRecord, $clientRef);
            if ($msgRecord && !empty($msgRecord->mentioned_jids)) {
                // Resolve @digits tokens → {jid,phone,name} chips so the
                // response + broadcast render names, not bare numbers.
                $this->decorateMentions($conversation, collect([$msgRecord]));
            }

            $convLastStatus = WhatsAppEngineReconciler::statusRank($msgRecord?->status) >= WhatsAppEngineReconciler::statusRank('sent')
                ? $msgRecord->status
                : 'sent';
            $conversation->update(array_merge([
                'last_message' => $text,
                'last_message_type' => 'text',
                'last_message_direction' => 'outgoing',
                'last_message_status' => $convLastStatus,
                'last_message_at' => now(),
                'last_outgoing_user_id' => $request->user()->id,
                'unread_count' => 0,
            ], $this->humanSendReopenPatch($conversation)));

            // Replying implies reading — blue-tick the sender's pending
            // incoming messages and clear the unread badge on the owner's
            // phone via the markChatAsRead app-state mutation.
            $this->sendReadReceipts($conversation);

            $actor = $request->user();
            $msgArr = $msgRecord?->toArray();
            $convSnapshot = array_merge(
                $conversation->only([
                    'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                    'contact_avatar', 'last_message', 'last_message_at',
                    'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                    'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                    'last_outgoing_user_id',
                ]),
                [
                    'last_outgoing_user' => ['id' => $actor->id, 'name' => $actor->name],
                    'assigned_agent' => $conversation->assignedAgent ? [
                        'id' => $conversation->assignedAgent->id,
                        'name' => $conversation->assignedAgent->name,
                    ] : null,
                ]
            );
            $convId = $conversation->id;
            $convUserId = $conversation->user_id;
            $sessId = $session->id;
            $msgDbId = $msgRecord?->id;
            $actorId = $actor->id;
            $actorName = $actor->name ?? $actor->email;
            $ip = $request->ip();
            $preview = mb_substr($text, 0, 120);

            // Post-send side effects (push buffer reset, Reverb broadcast, bot
            // handoff, audit log) run after fastcgi_finish_request so the caller
            // gets an immediate HTTP 200 without waiting on Reverb/cache/audit IO.
            defer(function () use (
                $actorId, $actorName, $convId, $convUserId, $sessId, $msgDbId, $msgArr, $convSnapshot, $ip, $preview
            ) {
                \App\Services\ExpoPushService::clearConversation($actorId, $convId);
                try {
                    event(new \App\Events\CrmRealtimeEvent($convUserId, 'message.new', [
                        'session_id' => $sessId,
                        'conversation_id' => $convId,
                        'conversation' => $convSnapshot,
                        'message' => $msgArr,
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('CRM broadcast (outgoing) failed: ' . $e->getMessage());
                }
                try {
                    $ar = \App\Models\WhatsAppAutoReply::where('user_id', $convUserId)
                        ->where('session_id', $sessId)
                        ->where('is_enabled', true)
                        ->where('mode', 'ai')
                        ->first();
                    if ($ar && (int) $ar->ai_handoff_minutes > 0) {
                        WhatsAppConversation::where('id', $convId)
                            ->update(['ai_disabled_until' => now()->addMinutes((int) $ar->ai_handoff_minutes)]);
                    }
                } catch (\Throwable $ignored) {}
                try {
                    \DB::table('crm_audit_logs')->insert([
                        'owner_id' => $convUserId,
                        'actor_id' => $actorId,
                        'actor_name' => $actorName,
                        'action' => 'message.send',
                        'conversation_id' => $convId,
                        'session_id' => $sessId,
                        'message_id' => $msgDbId,
                        'meta' => json_encode(['preview' => $preview], JSON_UNESCAPED_UNICODE),
                        'ip' => $ip,
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                } catch (\Throwable $ignored) {}
            });

            return response()->json([
                'success' => true,
                'message' => $msgRecord,
            ]);
        } catch (\Throwable $e) {
            Log::error("CRM sendMessage engine error: " . $e->getMessage());
            $recState = $reconciler->reconcile($msgRecord, 'crm_sync');
            if ($recState === 'already_sent') {
                $msgRecord = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                $attempt?->finish('deduped', ['external_message_id' => $msgRecord->message_id, 'error_message' => $e->getMessage()]);
                return response()->json(['success' => true, 'message' => $msgRecord, 'deduped' => true]);
            }
            if ($recState === 'in_flight') {
                $attempt?->finish('in_flight', ['error_message' => $e->getMessage()]);
                return response()->json([
                    'success' => false,
                    'code' => 'DUPLICATE_IN_FLIGHT',
                    'message' => 'الرسالة قيد الإرسال بالفعل',
                    'message_row' => $msgRecord->fresh('sentBy:id,name') ?? $msgRecord,
                ], 409);
            }
            $kind = WhatsAppEngineReconciler::classifyThrowable($e);
            if ($kind === 'ambiguous') {
                $msgRecord->update([
                    'status' => WhatsAppMessage::STATUS_AMBIGUOUS,
                    'error_message' => 'انتهت مهلة الانتظار — جاري التحقق من الإرسال',
                ]);
                $reconciler->syncConversationAndBroadcast($msgRecord);
                $attempt?->finish('ambiguous', ['error_code' => 'SEND_AMBIGUOUS', 'error_message' => $e->getMessage()]);
                return response()->json([
                    'success' => false,
                    'code' => 'SEND_AMBIGUOUS',
                    'message' => 'انتهت مهلة الاستجابة من الواتساب — جاري التأكد قبل إعادة الإرسال',
                    'message_row' => $msgRecord->fresh('sentBy:id,name') ?? $msgRecord,
                ], 504);
            }
            $msgRecord->update([
                'status' => WhatsAppMessage::STATUS_FAILED,
                'failed_at' => now(),
                'error_message' => mb_substr($e->getMessage(), 0, 500),
            ]);
            $reconciler->syncConversationAndBroadcast($msgRecord);
            $attempt?->finish('failed_transient', ['error_message' => $e->getMessage()]);
            return response()->json([
                'success' => false,
                'code' => 'SEND_FAILED',
                'message' => 'فشل إرسال الرسالة: ' . $e->getMessage(),
                'message_row' => $msgRecord->fresh('sentBy:id,name') ?? $msgRecord,
            ], 500);
        }
    }

    /**
     * Reconcile or retry a stored failed/ambiguous outgoing message by DB id
     * using its durable idempotency_key so a retry adopts any prior send.
     */
    public function retryMessage(Request $request, $id)
    {
        $allowedSessionIds = $this->getAllowedSessionIds();
        $msgRecord = WhatsAppMessage::whereIn('session_id', $allowedSessionIds)
            ->where('id', (int) $id)
            ->where('direction', 'outgoing')
            ->firstOrFail();
        if ($msgRecord->crm_hidden_at) {
            return response()->json(['success' => false, 'message' => 'الرسالة غير متاحة في التطبيق'], 404);
        }

        $conversation = WhatsAppConversation::findOrFail($msgRecord->conversation_id);
        if ($locker = $this->conversationLocker($conversation, $request->user())) {
            return $this->lockedResponse($locker);
        }

        $reconciler = app(WhatsAppEngineReconciler::class);
        $recState = $reconciler->reconcile($msgRecord, 'crm_retry');
        if ($recState === 'already_sent') {
            return response()->json([
                'success' => true,
                'message' => $msgRecord->fresh('sentBy:id,name'),
                'deduped' => true,
            ]);
        }
        if ($recState === 'in_flight') {
            return response()->json([
                'success' => false,
                'code' => 'DUPLICATE_IN_FLIGHT',
                'message' => 'الرسالة قيد الإرسال بالفعل',
                'message_row' => $msgRecord->fresh('sentBy:id,name'),
            ], 409);
        }

        if (!in_array($msgRecord->status, [WhatsAppMessage::STATUS_FAILED, WhatsAppMessage::STATUS_AMBIGUOUS], true)) {
            return response()->json([
                'success' => true,
                'message' => $msgRecord->fresh('sentBy:id,name'),
            ]);
        }

        $result = $this->performStoredMessageRetry($msgRecord);
        return response()->json($result['body'], $result['status']);
    }

    /**
     * Re-send a stored outgoing row through the engine using the SAME row and
     * the SAME idempotency key — no second stanza is possible for a send that
     * already went out. Shared by the manual retry endpoint and the automatic
     * retry chain (RetryCrmMessageJob) so both paths behave identically.
     *
     * @return array{status:int, body:array}
     */
    public function performStoredMessageRetry(WhatsAppMessage $msgRecord, bool $fromQueue = false): array
    {
        $conversation = WhatsAppConversation::findOrFail($msgRecord->conversation_id);
        $reconciler = app(WhatsAppEngineReconciler::class);

        $session = $msgRecord->session ?: $conversation->session;
        if (!$session || !$this->sessionIsLive($session)) {
            if ($fromQueue && $this->scheduleMessageRetry($msgRecord, 'session_reconnecting')) {
                $msgRecord->update([
                    'status' => WhatsAppMessage::STATUS_RETRYING,
                    'error_message' => null,
                    'failed_at' => null,
                ]);
                $fresh = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                return ['status' => 200, 'body' => ['success' => true, 'queued' => true, 'message' => $fresh, 'message_row' => $fresh]];
            }
            return ['status' => 400, 'body' => ['success' => false, 'message' => 'الجهاز غير متصل حالياً بالواتساب']];
        }

        $token = $session->session_token ?: (string) $session->id;
        $dest = $this->resolveDestJid($conversation);
        $idemKey = $msgRecord->idempotency_key ?: ('wa_msg_' . $msgRecord->id);
        $msgRecord->update([
            'status' => WhatsAppMessage::STATUS_PENDING,
            'error_message' => null,
            'idempotency_key' => $idemKey,
        ]);

        $attempt = WhatsAppSendAttempt::start($msgRecord->id, 'crm_retry', $idemKey);
        try {
            $type = $msgRecord->message_type ?: 'text';
            if ($type === 'text') {
                $payload = [
                    'sessionId' => $token,
                    'to' => $dest,
                    'message' => (string) $msgRecord->message,
                    'type' => 'text',
                    'clientMessageId' => $idemKey,
                    'forwarded' => (bool) $msgRecord->is_forwarded,
                    ...$this->peerLidParams($dest),
                ];
                if (!empty($msgRecord->mentioned_jids)) {
                    $payload['mentions'] = $msgRecord->mentioned_jids;
                }
                if ($msgRecord->reply_to_id) {
                    $quoted = $this->findQuotedMessage($conversation, (string) $msgRecord->reply_to_id);
                    if ($quoted && $quoted->message_id) {
                        $payload['replyTo'] = $this->buildReplyTo($quoted, $session, $conversation);
                    }
                }
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-message", $payload);
            } else {
                $mediaUrl = $msgRecord->media_url;
                $localPath = $mediaUrl && !str_starts_with($mediaUrl, 'http')
                    ? public_path(ltrim($mediaUrl, '/'))
                    : null;
                if ($localPath && !is_file($localPath)) {
                    $localPath = null;
                }
                if (!$localPath && !$mediaUrl) {
                    $msgRecord->update(['status' => WhatsAppMessage::STATUS_FAILED, 'error_message' => 'ملف الوسائط غير متوفر لإعادة الإرسال']);
                    $attempt?->finish('failed_definite', ['error_message' => 'media missing']);
                    return ['status' => 422, 'body' => ['success' => false, 'message' => 'ملف الوسائط غير متوفر لإعادة الإرسال']];
                }
                $enginePayload = array_filter([
                    'sessionId' => $token,
                    'to' => $dest,
                    'type' => $type,
                    'caption' => $msgRecord->media_caption ?? '',
                    'fileName' => $msgRecord->media_meta['fileName'] ?? null,
                    'mimeType' => $msgRecord->media_mime_type,
                    'seconds' => $msgRecord->media_meta['seconds'] ?? null,
                    'localFilePath' => $localPath,
                    'content' => $localPath ? null : $mediaUrl,
                    'clientMessageId' => $idemKey,
                    'forwarded' => (bool) $msgRecord->is_forwarded,
                    ...$this->peerLidParams($dest),
                ], fn ($v) => $v !== null);
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-media", $enginePayload);
            }

            $engineData = $res->json();
            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $err = (string) ($engineData['message'] ?? ('HTTP ' . $res->status()));
                $kind = WhatsAppEngineReconciler::classifyResponse($res);
                if ($kind === 'in_flight') {
                    $attempt?->finish('in_flight', ['http_status' => $res->status(), 'error_message' => $err]);
                    return ['status' => 409, 'body' => [
                        'success' => false,
                        'code' => 'DUPLICATE_IN_FLIGHT',
                        'message' => 'الرسالة قيد الإرسال بالفعل',
                        'message_row' => $msgRecord->fresh('sentBy:id,name'),
                    ]];
                }
                if ($kind === 'ambiguous') {
                    if ($reconciler->reconcile($msgRecord, 'crm_retry') === 'already_sent') {
                        $msgRecord = $msgRecord->fresh('sentBy:id,name');
                        $attempt?->finish('deduped', ['http_status' => $res->status(), 'external_message_id' => $msgRecord->message_id]);
                        return ['status' => 200, 'body' => ['success' => true, 'message' => $msgRecord, 'deduped' => true]];
                    }
                    $msgRecord->update(['status' => WhatsAppMessage::STATUS_AMBIGUOUS, 'error_message' => 'انتهت مهلة الانتظار — جاري التحقق من الإرسال']);
                    $reconciler->syncConversationAndBroadcast($msgRecord);
                    $attempt?->finish('ambiguous', ['http_status' => $res->status(), 'error_message' => $err]);
                    return ['status' => 504, 'body' => ['success' => false, 'code' => 'SEND_AMBIGUOUS', 'message' => 'انتهت مهلة الاستجابة — جاري التأكد', 'message_row' => $msgRecord->fresh('sentBy:id,name')]];
                }
                $errCode = $engineData['code'] ?? null;
                if ($this->maybeScheduleMessageRetry($msgRecord, $res, $err, $errCode, 'crm_retry')) {
                    $attempt?->finish('failed_transient', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    $fresh = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                    return ['status' => 200, 'body' => ['success' => true, 'queued' => true, 'message' => $fresh, 'message_row' => $fresh]];
                }
                $msgRecord->update(['status' => WhatsAppMessage::STATUS_FAILED, 'failed_at' => now(), 'error_message' => mb_substr($err, 0, 500)]);
                $reconciler->syncConversationAndBroadcast($msgRecord);
                $attempt?->finish($kind === 'transient' ? 'failed_transient' : 'failed_definite', ['http_status' => $res->status(), 'error_message' => $err]);
                return ['status' => 502, 'body' => ['success' => false, 'code' => $errCode ?? 'SEND_FAILED', 'message' => 'فشل إرسال الرسالة: ' . $err, 'message_row' => $msgRecord->fresh('sentBy:id,name')]];
            }

            $messageId = $engineData['messageId'] ?? ('out_' . uniqid());
            $msgRecord = $reconciler->promoteSentRow($msgRecord, $messageId, [
                'idempotency_key' => $idemKey,
            ]);
            $attempt?->finish(!empty($engineData['deduped']) ? 'deduped' : 'accepted', ['http_status' => $res->status(), 'external_message_id' => $msgRecord->message_id]);
            $reconciler->syncConversationAndBroadcast($msgRecord);
            $msgRecord->loadMissing('sentBy:id,name');
            return ['status' => 200, 'body' => ['success' => true, 'message' => $msgRecord]];
        } catch (\Throwable $e) {
            $recState = $reconciler->reconcile($msgRecord, 'crm_retry');
            if ($recState === 'already_sent') {
                $msgRecord = $msgRecord->fresh('sentBy:id,name');
                $attempt?->finish('deduped', ['external_message_id' => $msgRecord->message_id, 'error_message' => $e->getMessage()]);
                return ['status' => 200, 'body' => ['success' => true, 'message' => $msgRecord, 'deduped' => true]];
            }
            $kind = WhatsAppEngineReconciler::classifyThrowable($e);
            $msgRecord->update([
                'status' => $kind === 'ambiguous' ? WhatsAppMessage::STATUS_AMBIGUOUS : WhatsAppMessage::STATUS_FAILED,
                'error_message' => mb_substr($e->getMessage(), 0, 500),
            ]);
            if ($kind !== 'ambiguous') {
                $msgRecord->update(['failed_at' => now()]);
            }
            $reconciler->syncConversationAndBroadcast($msgRecord);
            $attempt?->finish($kind === 'ambiguous' ? 'ambiguous' : 'failed_transient', ['error_message' => $e->getMessage()]);
            return ['status' => $kind === 'ambiguous' ? 504 : 500, 'body' => [
                'success' => false,
                'code' => $kind === 'ambiguous' ? 'SEND_AMBIGUOUS' : 'SEND_FAILED',
                'message' => 'فشل إعادة الإرسال: ' . $e->getMessage(),
                'message_row' => $msgRecord->fresh('sentBy:id,name'),
            ]];
        }
    }

    /**
     * Agent typing indicator — relays a 'composing'/'paused' chatstate to
     * WhatsApp so the contact sees the agent typing, like WhatsApp Web.
     */
    public function sendTyping(Request $request)
    {
        $request->validate([
            'conversation_id' => 'required|integer',
            'state' => 'nullable|string|in:composing,paused',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $request->conversation_id)
            ->firstOrFail();

        // Locked chat → don't leak the other agent's typing to the customer.
        if ($this->conversationLocker($conversation, $request->user())) {
            return response()->json(['success' => true]);
        }

        $session = $conversation->session;
        if (!$session || $session->status !== 'connected' || !$conversation->contact_jid) {
            return response()->json(['success' => true]); // silently no-op
        }

        // Throttle: composing stanzas would otherwise fire per keystroke.
        $throttleKey = "crm_typing_{$conversation->id}_{$request->user()->id}";
        try {
            if (!Cache::add($throttleKey, 1, 4)) {
                return response()->json(['success' => true]);
            }
        } catch (\Throwable $e) {
            return response()->json(['success' => true]); // skip quietly
        }

        try {
            $token = $session->session_token ?: (string) $session->id;
            $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-presence", [
                'sessionId' => $token,
                'state' => $request->input('state', 'composing'),
                'to' => $conversation->contact_jid,
            ]);
        } catch (\Throwable $e) {
            Log::debug('CRM typing relay failed: ' . $e->getMessage());
        }

        return response()->json(['success' => true]);
    }

    /**
     * Send rich media (Image, Video, Audio, Voice, Document) in CRM chat
     */
    public function sendMedia(Request $request)
    {
        $request->validate([
            'conversation_id' => 'required|integer',
            'type' => 'required|string|in:image,video,audio,voice,document,sticker',
            'caption' => 'nullable|string',
            'session_id' => 'nullable|integer',
            // no |string — older app builds send the numeric row id here.
            'reply_to_id' => 'nullable',
            'mentions' => 'nullable|array|max:50',
            'mentions.*' => 'string|max:64',
            'file' => 'nullable|file|max:51200', // max 50MB
            'media_url' => 'nullable|string',
            'edit_spec' => 'nullable|string|max:200000',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $request->conversation_id)
            ->firstOrFail();

        if (CrmConversationPrivacy::isClearedInactive($conversation)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }

        if ($locker = $this->conversationLocker($conversation, $request->user())) {
            return $this->lockedResponse($locker);
        }

        if ($err = $this->attemptClaim($conversation, $request->user())) {
            return $this->claimErrorResponse($err);
        }

        $owner = $this->resolveOwner();
        try {
            $this->subscriptionService->assertCanSendMessage($owner);
        } catch (\RuntimeException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'code' => 'MESSAGE_LIMIT_REACHED',
            ], 403);
        }

        $session = $conversation->session;
        if ($request->filled('session_id') && in_array($request->session_id, $allowedSessionIds)) {
            $session = WhatsAppSession::find($request->session_id) ?: $session;
        }

        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً'], 400);
        }

        $dest = $this->resolveDestJid($conversation);
        if (!preg_match('/^[^@]+@[^@]+$/', (string) $dest)) {
            return response()->json(['success' => false, 'message' => 'عنوان المحادثة غير صالح — لا يمكن الإرسال'], 422);
        }
        $token = $session->session_token ?: (string) $session->id;

        $clientRef = is_scalar($request->input('client_ref')) ? trim((string) $request->input('client_ref')) : '';
        $idemKey = $clientRef !== ''
            ? 'cref_' . mb_substr($clientRef, 0, 80)
            : 'crm_med_' . (string) Str::uuid();
        $reconciler = app(WhatsAppEngineReconciler::class);

        $existing = WhatsAppMessage::where('session_id', $session->id)
            ->where('idempotency_key', $idemKey)
            ->first()
            ?? ($clientRef !== '' ? $this->findClientRefDuplicate($conversation, $clientRef) : null);

        if ($existing) {
            $state = $reconciler->reconcile($existing, 'crm_media');
            $existingFresh = $existing->fresh('sentBy:id,name') ?? $existing;
            if ($state === 'already_sent') {
                return response()->json(['success' => true, 'message' => $existingFresh, 'deduped' => true]);
            }
            if ($state === 'in_flight') {
                return response()->json([
                    'success' => false,
                    'code' => 'DUPLICATE_IN_FLIGHT',
                    'message' => 'الوسائط قيد الإرسال بالفعل',
                    'message_row' => $existingFresh,
                ], 409);
            }
        }

        $type = $request->type;
        $caption = $request->caption ?? '';

        $mediaUrl = null;
        $localFilePath = null;
        $waveformB64 = null;
        $mimeType = null;
        $fileName = null;
        $fileSize = 0;
        $base64Content = null;
        $seconds = null;

        if ($request->hasFile('file')) {
            $uploadedFile = $request->file('file');
            $fileName = $uploadedFile->getClientOriginalName();
            $mimeType = $uploadedFile->getMimeType();
            $fileSize = $uploadedFile->getSize();

            // Save to public storage
            $ext = $uploadedFile->getClientOriginalExtension() ?: ($type === 'image' ? 'jpg' : ($type === 'video' ? 'mp4' : 'ogg'));
            $storedName = 'crm_' . time() . '_' . Str::random(8) . '.' . $ext;
            $uploadedFile->move(public_path('storage/crm_media'), $storedName);
            $localFilePath = public_path('storage/crm_media/' . $storedName);
            $mediaUrl = '/storage/crm_media/' . $storedName;

            if ($request->filled('edit_spec')) {
                $editSpec = json_decode((string) $request->input('edit_spec'), true);
                if (is_array($editSpec)) {
                    $editor = app(\App\Services\CrmMediaEditService::class);
                    $srcMediaPath = $localFilePath;
                    if ($type === 'image' && $editor->hasImageChanges($editSpec)) {
                        $edited = $editor->applyImageEdits($srcMediaPath, $editSpec, public_path('storage/crm_media'));
                        if ($edited && is_file($edited['path'])) {
                            @unlink($srcMediaPath);
                            $storedName = $edited['name'];
                            $localFilePath = $edited['path'];
                            $mediaUrl = '/storage/crm_media/' . $storedName;
                            $mimeType = $edited['mime'];
                            $fileSize = (int) @filesize($localFilePath);
                            $fileName = pathinfo((string) $fileName, PATHINFO_FILENAME) . '.jpg';
                        }
                    } elseif ($type === 'video' && $editor->hasVideoChanges($editSpec)) {
                        $edited = $editor->applyVideoEdits($srcMediaPath, $editSpec, public_path('storage/crm_media'));
                        if ($edited && is_file($edited['path'])) {
                            @unlink($srcMediaPath);
                            $storedName = $edited['name'];
                            $localFilePath = $edited['path'];
                            $mediaUrl = '/storage/crm_media/' . $storedName;
                            $mimeType = $edited['mime'];
                            $seconds = $edited['seconds'] ?? $seconds;
                            $fileSize = (int) @filesize($localFilePath);
                            $fileName = pathinfo((string) $fileName, PATHINFO_FILENAME) . '.mp4';
                        }
                    }
                }
            }

            // Browser MediaRecorder emits webm/opus and mobile records AAC m4a —
            // WhatsApp rejects voice notes that aren't real ogg/opus. Single-pass
            // ffmpeg emits BOTH the ogg/opus file AND raw 8kHz mono PCM so we
            // get exact duration + 64-byte waveform without spawning ffprobe or
            // a second ffmpeg in the Node engine.
            if (($type === 'voice' || $type === 'audio')
                && (str_starts_with((string) $mimeType, 'audio/') || str_starts_with((string) $mimeType, 'video/'))) {
                $srcPath = $localFilePath;
                $oggName = 'crm_' . time() . '_' . Str::random(8) . '.ogg';
                $oggPath = public_path('storage/crm_media/' . $oggName);
                $pcmPath = sys_get_temp_dir() . '/wavixa_pcm_' . Str::random(8) . '.s16';

                try {
                    \Illuminate\Support\Facades\Process::run([
                        'ffmpeg', '-y', '-v', 'error', '-i', $srcPath,
                        '-vn', '-c:a', 'libopus', '-b:a', '24k', '-ar', '48000', '-ac', '1', $oggPath,
                        '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', $pcmPath,
                    ])->throw();

                    if (is_file($pcmPath)) {
                        $pcmBytes = file_get_contents($pcmPath);
                        @unlink($pcmPath);
                        if (is_string($pcmBytes) && strlen($pcmBytes) >= 2) {
                            $sampleCount = intdiv(strlen($pcmBytes), 2);
                            $seconds = max(1, (int) round($sampleCount / 8000));
                            $waveformB64 = $this->computeWaveformFromPcm($pcmBytes, $sampleCount);
                        }
                    }

                    $fileSize = (int) @filesize($oggPath);
                    $mimeType = 'audio/ogg; codecs=opus';
                    @unlink($srcPath);
                    $localFilePath = $oggPath;
                    $mediaUrl = '/storage/crm_media/' . $oggName;
                    $fileName = $oggName;
                } catch (\Throwable $e) {
                    Log::warning("CRM voice transcode skipped: " . $e->getMessage());
                    @unlink($oggPath);
                    @unlink($pcmPath);
                }
            }
        } elseif ($request->filled('media_url')) {
            $mediaUrl = $request->media_url;
            $base64Content = $mediaUrl;
            $mediaPath = parse_url((string) $mediaUrl, PHP_URL_PATH) ?: '';
            if (str_starts_with($mediaPath, '/storage/crm_media/')) {
                $mediaName = basename($mediaPath);
                if ($mediaName !== '' && !str_contains($mediaName, '..')) {
                    foreach ([
                        public_path('storage/crm_media/' . $mediaName),
                        '/var/www/Wavixa/backend/public/storage/crm_media/' . $mediaName,
                    ] as $candidate) {
                        if (!is_file($candidate)) {
                            continue;
                        }
                        $localFilePath = $candidate;
                        $base64Content = null;
                        if (!$mimeType) {
                            $mimeType = $type === 'sticker' ? 'image/webp' : null;
                        }
                        if (!$fileSize) {
                            $fileSize = (int) @filesize($candidate);
                        }
                        break;
                    }
                }
            }
        } else {
            return response()->json(['success' => false, 'message' => 'يجب إرفاق ملف أو رابط وسائط'], 422);
        }

        try {
            $enginePayload = [
                'sessionId' => $token,
                'to' => $dest,
                'type' => $type,
                'caption' => $caption,
                'fileName' => $fileName,
                'mimeType' => $mimeType,
                'seconds' => $seconds,
                ...$this->peerLidParams($dest),
            ];
            if ($localFilePath) {
                $enginePayload['localFilePath'] = $localFilePath;
            } else {
                $enginePayload['content'] = $base64Content;
            }
            if ($waveformB64) {
                $enginePayload['waveform'] = $waveformB64;
            }
            $mentions = $this->sanitizeMentionJids($request->input('mentions'));
            if ($mentions) {
                $enginePayload['mentions'] = $mentions;
            }

            $replyToId = is_scalar($request->reply_to_id) ? (string) $request->reply_to_id : null;
            $quoted = $this->findQuotedMessage($conversation, $replyToId);
            if ($quoted && $quoted->message_id) {
                $enginePayload['replyTo'] = $this->buildReplyTo($quoted, $session, $conversation);
            }

            $pendingMeta = array_filter([
                'fileName' => $fileName,
                'seconds' => $seconds,
            ], fn ($v) => $v !== null && $v !== '');

            // Persist (or reuse) an Outbox row BEFORE calling the engine so
            // local media_url stays playable even across timeouts/retries.
            $pending = $existing;
            if (!$pending) {
                try {
                    $pending = WhatsAppMessage::create([
                        'user_id' => $conversation->user_id,
                        'sent_by_user_id' => $request->user()->id,
                        'session_id' => $session->id,
                        'conversation_id' => $conversation->id,
                        'from' => $session->phone_number,
                        'to' => $dest,
                        'message' => $caption ?: ($type === 'sticker' ? '' : ($type === 'voice' ? '[تسجيل صوتي]' : '[' . $type . ']')),
                        'message_type' => $type,
                        'message_id' => null,
                        'idempotency_key' => $idemKey,
                        'direction' => 'outgoing',
                        'origin' => WhatsAppMessage::ORIGIN_CRM_HUMAN,
                        'status' => WhatsAppMessage::STATUS_PENDING,
                        'media_url' => $mediaUrl,
                        'media_caption' => $caption ?: null,
                        'media_mime_type' => $mimeType,
                        'media_size' => $fileSize,
                        'media_meta' => $pendingMeta ?: null,
                        'reply_to_id' => $replyToId,
                        'mentioned_jids' => $mentions ?: null,
                        'payload' => $clientRef !== '' ? ['client_ref' => mb_substr($clientRef, 0, 80)] : null,
                        'sent_at' => now(),
                        'timestamp' => now(),
                    ]);
                } catch (QueryException $qe) {
                    $pending = WhatsAppMessage::where('session_id', $session->id)
                        ->where('idempotency_key', $idemKey)
                        ->first();
                    if (!$pending) {
                        throw $qe;
                    }
                    $state = $reconciler->reconcile($pending, 'crm_media');
                    $pendingFresh = $pending->fresh('sentBy:id,name') ?? $pending;
                    if ($state === 'already_sent') {
                        return response()->json(['success' => true, 'message' => $pendingFresh, 'deduped' => true]);
                    }
                    if ($state === 'in_flight') {
                        return response()->json([
                            'success' => false,
                            'code' => 'DUPLICATE_IN_FLIGHT',
                            'message' => 'الوسائط قيد الإرسال بالفعل',
                            'message_row' => $pendingFresh,
                        ], 409);
                    }
                }
            } else {
                $pending->update([
                    'status' => WhatsAppMessage::STATUS_PENDING,
                    'error_message' => null,
                    'idempotency_key' => $pending->idempotency_key ?: $idemKey,
                    'origin' => $pending->origin ?: WhatsAppMessage::ORIGIN_CRM_HUMAN,
                    'media_url' => $mediaUrl ?: $pending->media_url,
                    'media_caption' => $caption ?: $pending->media_caption,
                    'media_mime_type' => $mimeType ?: $pending->media_mime_type,
                    'media_size' => $fileSize ?: $pending->media_size,
                    'media_meta' => $pendingMeta ?: $pending->media_meta,
                ]);
                $idemKey = $pending->idempotency_key;
            }

            $attempt = WhatsAppSendAttempt::start($pending->id, 'crm_media', $idemKey);
            $enginePayload['clientMessageId'] = $idemKey;

            $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-media", $enginePayload);
            $engineData = $res->json();

            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $err = (string) ($engineData['message'] ?? ('HTTP ' . $res->status()));
                $errCode = is_array($engineData) ? ($engineData['code'] ?? null) : null;
                $kind = WhatsAppEngineReconciler::classifyResponse($res);

                if ($kind === 'in_flight') {
                    $attempt?->finish('in_flight', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    return response()->json([
                        'success' => false,
                        'code' => 'DUPLICATE_IN_FLIGHT',
                        'message' => 'الوسائط قيد الإرسال بالفعل',
                        'message_row' => $pending->fresh('sentBy:id,name') ?? $pending,
                    ], 409);
                }

                if ($kind === 'ambiguous') {
                    if ($reconciler->reconcile($pending, 'crm_media') === 'already_sent') {
                        $pending = $pending->fresh('sentBy:id,name') ?? $pending;
                        $attempt?->finish('deduped', ['http_status' => $res->status(), 'external_message_id' => $pending->message_id]);
                        return response()->json(['success' => true, 'message' => $pending, 'deduped' => true]);
                    }
                    $pending->update([
                        'status' => WhatsAppMessage::STATUS_AMBIGUOUS,
                        'error_message' => 'انتهت مهلة الانتظار — جاري التحقق من الإرسال',
                    ]);
                    $reconciler->syncConversationAndBroadcast($pending);
                    $attempt?->finish('ambiguous', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    return response()->json([
                        'success' => false,
                        'code' => 'SEND_AMBIGUOUS',
                        'message' => 'انتهت مهلة الاستجابة من الواتساب — جاري التأكد قبل إعادة الإرسال',
                        'message_row' => $pending->fresh('sentBy:id,name') ?? $pending,
                    ], 504);
                }

                Log::warning("CRM sendMedia engine rejected [{$res->status()}] ({$errCode}): {$err}");
                if ($this->maybeScheduleMessageRetry($pending, $res, $err, $errCode, 'crm_media')) {
                    $attempt?->finish('failed_transient', ['http_status' => $res->status(), 'error_code' => $errCode, 'error_message' => $err]);
                    $fresh = $pending->fresh('sentBy:id,name') ?? $pending;
                    return response()->json([
                        'success' => true,
                        'queued' => true,
                        'message' => $fresh,
                        'message_row' => $fresh,
                    ]);
                }
                $pending->update([
                    'status' => WhatsAppMessage::STATUS_FAILED,
                    'failed_at' => now(),
                    'error_message' => mb_substr($err, 0, 500),
                ]);
                $reconciler->syncConversationAndBroadcast($pending);
                $attempt?->finish($kind === 'transient' ? 'failed_transient' : 'failed_definite', [
                    'http_status' => $res->status(),
                    'error_code' => $errCode,
                    'error_message' => $err,
                ]);
                return response()->json([
                    'success' => false,
                    'code' => $errCode ?: 'SEND_FAILED',
                    'message' => 'فشل إرسال الوسائط: ' . $err,
                    'message_row' => $pending->fresh('sentBy:id,name') ?? $pending,
                ], 502);
            }
            $messageId = $engineData['messageId'] ?? ('out_media_' . uniqid());

            $msgRecord = $reconciler->promoteSentRow($pending, $messageId, array_filter([
                'conversation_id' => $conversation->id,
                'sent_by_user_id' => $request->user()->id,
                'origin' => WhatsAppMessage::ORIGIN_CRM_HUMAN,
                'idempotency_key' => $idemKey,
                'media_url' => $mediaUrl,
                'media_caption' => $caption,
                'media_mime_type' => $mimeType,
                'media_size' => $fileSize,
                'message_type' => $type,
                'reply_to_id' => $replyToId,
                'media_meta' => $pendingMeta ?: null,
            ], fn ($v) => $v !== null && $v !== ''));
            $attempt?->finish(!empty($engineData['deduped']) ? 'deduped' : 'accepted', [
                'http_status' => $res->status(),
                'external_message_id' => $msgRecord->message_id,
            ]);

            $this->stampClientRef($msgRecord, $clientRef);
            $msgRecord?->loadMissing('sentBy:id,name');
            if ($msgRecord && !empty($msgRecord->mentioned_jids)) {
                $this->decorateMentions($conversation, collect([$msgRecord]));
            }

            $convLastStatus = WhatsAppEngineReconciler::statusRank($msgRecord?->status) >= WhatsAppEngineReconciler::statusRank('sent')
                ? $msgRecord->status
                : 'sent';
            $conversation->update(array_merge([
                'last_message' => $caption ?: ($type === 'image' ? '📷 صورة' : ($type === 'video' ? '🎥 فيديو' : '🎤 تسجيل صوتي')),
                'last_message_type' => $type,
                'last_message_direction' => 'outgoing',
                'last_message_status' => $convLastStatus,
                'last_message_at' => now(),
                'last_outgoing_user_id' => $request->user()->id,
                'unread_count' => 0,
            ], $this->humanSendReopenPatch($conversation)));

            // Replying implies reading — clear the unread badge on the
            // owner's phone (markChatAsRead), same as a text reply.
            $this->sendReadReceipts($conversation);

            $actor = $request->user();
            $msgArr = $msgRecord?->toArray();
            $convSnapshot = array_merge(
                $conversation->only([
                    'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                    'contact_avatar', 'last_message', 'last_message_at',
                    'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                    'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                    'last_outgoing_user_id',
                ]),
                [
                    'last_outgoing_user' => ['id' => $actor->id, 'name' => $actor->name],
                    'assigned_agent' => $conversation->assignedAgent ? [
                        'id' => $conversation->assignedAgent->id,
                        'name' => $conversation->assignedAgent->name,
                    ] : null,
                ]
            );
            $convId = $conversation->id;
            $convUserId = $conversation->user_id;
            $sessId = $session->id;
            $actorId = $actor->id;

            // Clear push buffer & broadcast to other agents after response flush.
            defer(function () use ($actorId, $convId, $convUserId, $sessId, $convSnapshot, $msgArr) {
                \App\Services\ExpoPushService::clearConversation($actorId, $convId);
                try {
                    event(new \App\Events\CrmRealtimeEvent($convUserId, 'message.new', [
                        'session_id' => $sessId,
                        'conversation_id' => $convId,
                        'conversation' => $convSnapshot,
                        'message' => $msgArr,
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('CRM broadcast (outgoing media) failed: ' . $e->getMessage());
                }
            });

            return response()->json([
                'success' => true,
                'message' => $msgRecord,
            ]);
        } catch (\Throwable $e) {
            Log::error("CRM sendMedia engine error: " . $e->getMessage());
            if (isset($pending) && $pending instanceof WhatsAppMessage) {
                $recState = $reconciler->reconcile($pending, 'crm_media');
                if ($recState === 'already_sent') {
                    $pending = $pending->fresh('sentBy:id,name') ?? $pending;
                    if (isset($attempt)) {
                        $attempt->finish('deduped', ['external_message_id' => $pending->message_id, 'error_message' => $e->getMessage()]);
                    }
                    return response()->json(['success' => true, 'message' => $pending, 'deduped' => true]);
                }
                if ($recState === 'in_flight') {
                    if (isset($attempt)) {
                        $attempt->finish('in_flight', ['error_message' => $e->getMessage()]);
                    }
                    return response()->json([
                        'success' => false,
                        'code' => 'DUPLICATE_IN_FLIGHT',
                        'message' => 'الوسائط قيد الإرسال بالفعل',
                        'message_row' => $pending->fresh('sentBy:id,name') ?? $pending,
                    ], 409);
                }
                $kind = WhatsAppEngineReconciler::classifyThrowable($e);
                if ($kind === 'ambiguous') {
                    $pending->update([
                        'status' => WhatsAppMessage::STATUS_AMBIGUOUS,
                        'error_message' => 'انتهت مهلة الانتظار — جاري التحقق من الإرسال',
                    ]);
                    $reconciler->syncConversationAndBroadcast($pending);
                    if (isset($attempt)) {
                        $attempt->finish('ambiguous', ['error_code' => 'SEND_AMBIGUOUS', 'error_message' => $e->getMessage()]);
                    }
                    return response()->json([
                        'success' => false,
                        'code' => 'SEND_AMBIGUOUS',
                        'message' => 'انتهت مهلة الاستجابة من الواتساب — جاري التأكد قبل إعادة الإرسال',
                        'message_row' => $pending->fresh('sentBy:id,name') ?? $pending,
                    ], 504);
                }
                $pending->update([
                    'status' => WhatsAppMessage::STATUS_FAILED,
                    'failed_at' => now(),
                    'error_message' => mb_substr($e->getMessage(), 0, 500),
                ]);
                $reconciler->syncConversationAndBroadcast($pending);
                if (isset($attempt)) {
                    $attempt->finish('failed_transient', ['error_message' => $e->getMessage()]);
                }
            }
            return response()->json([
                'success' => false,
                'code' => 'SEND_FAILED',
                'message' => 'فشل إرسال الوسائط: ' . $e->getMessage(),
                'message_row' => isset($pending) && $pending instanceof WhatsAppMessage ? ($pending->fresh('sentBy:id,name') ?? $pending) : null,
            ], 500);
        }
    }

    private function computeWaveformFromPcm(string $pcm, int $sampleCount): ?string
    {
        if ($sampleCount <= 0) {
            return null;
        }
        $buckets = 64;
        $per = max(1, intdiv($sampleCount, $buckets));
        $rms = array_fill(0, $buckets, 0.0);
        $peak = 0.0;
        for ($b = 0; $b < $buckets; $b++) {
            $start = $b * $per;
            $end = min($start + $per, $sampleCount);
            if ($end <= $start) {
                break;
            }
            $sum = 0.0;
            $n = $end - $start;
            $samples = unpack('s*', substr($pcm, $start * 2, $n * 2));
            foreach ($samples as $s) {
                $sum += $s * $s;
            }
            $v = sqrt($sum / $n);
            $rms[$b] = $v;
            if ($v > $peak) {
                $peak = $v;
            }
        }
        if ($peak <= 0.0) {
            return null;
        }
        $out = '';
        for ($b = 0; $b < $buckets; $b++) {
            $val = min(255, (int) round(($rms[$b] / $peak) * 100));
            $out .= chr($val);
        }
        return base64_encode($out);
    }

    /**
     * OG-tag scrape for text-status link previews — WhatsApp's client does
     * this on-device; we do it server-side before fan-out. Failure is fine:
     * the story posts without a card. Returns fields shaped for the
     * engine's extendedTextMessage (matchedText/canonicalUrl/title/
     * description/jpegThumbnail base64).
     */
    private function fetchStatusLinkPreview(string $url): ?array
    {
        try {
            $resp = Http::timeout(5)
                ->withHeaders(['User-Agent' => 'WhatsApp/2.25.0 (iPhone; iOS 18.0)'])
                ->get($url);
            if (!$resp->successful()) {
                return null;
            }
            $html = substr((string) $resp->body(), 0, 400_000);
            $meta = function (string $prop) use ($html): ?string {
                if (preg_match('/<meta[^>]+property=["\']og:' . $prop . '["\'][^>]+content=["\']([^"\']+)/i', $html, $m)
                    || preg_match('/<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:' . $prop . '["\']/i', $html, $m)) {
                    return html_entity_decode(trim($m[1]), ENT_QUOTES | ENT_HTML5, 'UTF-8');
                }
                return null;
            };
            $title = $meta('title') ?? (preg_match('/<title[^>]*>([^<]+)</i', $html, $tm) ? trim($tm[1]) : null);
            $desc = $meta('description')
                ?? (preg_match('/<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)/i', $html, $dm) ? trim($dm[1]) : null);
            $canonical = $meta('url')
                ?? (preg_match('/<link[^>]+rel=["\']canonical["\'][^>]+href=["\']([^"\']+)/i', $html, $cm) ? trim($cm[1]) : null);
            $img = $meta('image');

            $thumbB64 = null;
            if ($img) {
                if (!preg_match('/^https?:\/\//i', $img)) {
                    $img = rtrim(preg_replace('/^(https?:\/\/[^\/]+).*$/', '$1', $url), '/') . '/' . ltrim($img, '/');
                }
                try {
                    $ir = Http::timeout(5)->get($img);
                    if ($ir->successful() && strlen($ir->body()) > 0 && strlen($ir->body()) < 400_000) {
                        $thumbB64 = base64_encode($ir->body());
                    }
                } catch (\Throwable) {
                }
            }

            if (!$title && !$desc) {
                return null;
            }
            return [
                'matchedText' => $url,
                'canonicalUrl' => $canonical ?: $url,
                'title' => $title ? mb_substr($title, 0, 120) : null,
                'description' => $desc ? mb_substr($desc, 0, 300) : null,
                'thumbnailB64' => $thumbB64,
            ];
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * Send reaction to a message
     */
    public function sendReaction(Request $request)
    {
        $request->validate([
            // no |string — old builds send the numeric row id (the lookup
            // below resolves message_id OR id).
            'message_id' => 'required',
            'emoji' => 'nullable|string',
            'conversation_id' => 'required|integer',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $request->conversation_id)
            ->firstOrFail();

        if ($locker = $this->conversationLocker($conversation, $request->user())) {
            return $this->lockedResponse($locker);
        }

        $session = $conversation->session;
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
        }

        $message = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->where(function ($q) use ($request) {
                $q->where('message_id', $request->message_id)
                  ->orWhere('id', $request->message_id);
            })
            ->whereNull('crm_hidden_at')
            ->firstOrFail();

        $token = $session->session_token ?: (string) $session->id;
        $dest = $this->resolveDestJid($conversation);
        $emoji = trim($request->emoji ?? '');

        // Group reactions must carry key.participant = the original sender's
        // JID or WhatsApp silently drops the stanza. `from` stores bare digits
        // — LID digits when the sender arrived via @lid, phone digits
        // otherwise — so resolve the right domain through the lid map.
        $participant = null;
        $isGroup = $this->isGroupConv($conversation);
        if ($isGroup && $message->direction !== 'outgoing') {
            $digits = preg_replace('/\D/', '', (string) ($message->from ?? ''));
            if ($digits !== '') {
                $lid = $digits . '@lid';
                // LIDs are stored as bare digits in `from` — recognize them by
                // the lid map, or by their characteristic length (> 13 digits,
                // always longer than an international phone number).
                $known = DB::table('whatsapp_lid_mappings')->where('lid', $lid)->exists();
                $participant = ($known || strlen($digits) > 13)
                    ? $lid
                    : $digits . '@s.whatsapp.net';
            }
        }

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-reaction", [
                'sessionId' => $token,
                'to' => $dest,
                'messageId' => $message->message_id,
                'emoji' => $emoji,
                'fromMe' => $message->direction === 'outgoing',
                'participant' => $participant,
                ...$this->peerLidParams($dest),
            ]);
            $engineData = $res->json();
            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $err = $engineData['message'] ?? ('HTTP ' . $res->status());
                Log::warning("CRM sendReaction engine rejected [{$res->status()}]: {$err}");
                return response()->json(['success' => false, 'message' => 'فشل إضافة التفاعل: ' . $err], 502);
            }

            // Update reactions in DB
            $reactions = is_array($message->reactions) ? $message->reactions : [];
            $sender = $session->phone_number ?: 'me';

            // Match every stored form of our own reaction — the phone OR any
            // @lid alias of this account — so a lid-shaped echo entry gets
            // updated/removed instead of duplicating beside the phone one.
            $selfKeys = [$sender];
            if ($session->phone_number) {
                $ownLids = DB::table('whatsapp_lid_mappings')
                    ->where('pn', $session->phone_number . '@s.whatsapp.net')
                    ->pluck('lid')
                    ->map(fn($l) => explode('@', (string) $l)[0])
                    ->all();
                $selfKeys = array_values(array_unique(array_merge($selfKeys, $ownLids)));
            }
            $matchesReactor = fn($r) => in_array($r['from'] ?? '', $selfKeys, true);

            if (empty($emoji)) {
                $reactions = array_values(array_filter($reactions, fn($r) => !$matchesReactor($r)));
            } else {
                $found = false;
                foreach ($reactions as &$r) {
                    if ($matchesReactor($r)) {
                        $r['from'] = $sender;
                        $r['emoji'] = $emoji;
                        $r['timestamp'] = time();
                        $found = true;
                        break;
                    }
                }
                unset($r);
                if (!$found) {
                    $reactions[] = [
                        'emoji' => $emoji,
                        'from' => $sender,
                        'timestamp' => time(),
                    ];
                }
            }

            $message->update(['reactions' => $reactions]);

            return response()->json([
                'success' => true,
                'message' => $message,
            ]);
        } catch (\Throwable $e) {
            Log::error("CRM sendReaction engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل إضافة التفاعل: ' . $e->getMessage()], 500);
        }
    }

    /**
     * Delete a stored message.
     * - for_everyone=true: sends a protocolMessage REVOKE through the engine
     *   (outgoing messages only) and stamps revoked_at — same badge the
     *   incoming "delete for everyone" webhook shows.
     * - otherwise: removes the local row only (WhatsApp "delete for me").
     */
    public function deleteMessage(Request $request)
    {
        // message_id arrives as a numeric DB id from the app OR a WA stanza
        // id string — no |string rule (numeric JSON would 422), the lookup
        // below already matches both columns.
        $request->validate([
            'message_id' => 'required',
            'conversation_id' => 'required|integer',
            'for_everyone' => 'nullable|boolean',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $request->conversation_id)
            ->firstOrFail();

        $mid = (string) $request->message_id;
        $message = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->where(function ($q) use ($mid) {
                $q->where('message_id', $mid);
                if (ctype_digit($mid)) {
                    $q->orWhere('id', (int) $mid);
                }
            })
            ->whereNull('crm_hidden_at')
            ->firstOrFail();

        if ($request->boolean('for_everyone')) {
            // Revoking reaches the customer's phone — same lock as sending.
            if ($locker = $this->conversationLocker($conversation, $request->user())) {
                return $this->lockedResponse($locker);
            }
            if ($message->direction !== 'outgoing' || !$message->message_id) {
                return response()->json(['success' => false, 'message' => 'الحذف عند الجميع متاح على رسائلك المرسلة بس'], 400);
            }

            $session = $conversation->session;
            if (!$session || !$this->sessionIsLive($session)) {
                return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
            }

            $token = $session->session_token ?: (string) $session->id;
            $dest = $this->resolveDestJid($conversation);

            try {
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/delete-message", [
                    'sessionId' => $token,
                    'to' => $dest,
                    'messageId' => $message->message_id,
                    ...$this->peerLidParams($dest),
                ]);
                // Laravel's HTTP client never throws on non-2xx — check the
                // body or the message is flagged deleted while WhatsApp kept it.
                $engineData = $res->json();
                if (!$res->successful() || !($engineData['success'] ?? false)) {
                    $err = $engineData['message'] ?? ('HTTP ' . $res->status());
                    Log::warning("CRM deleteMessage engine rejected: {$err}");
                    return response()->json(['success' => false, 'message' => 'فشل حذف الرسالة عند الجميع: ' . $err], 502);
                }
            } catch (\Throwable $e) {
                Log::error("CRM deleteMessage engine error: " . $e->getMessage());
                return response()->json(['success' => false, 'message' => 'فشل حذف الرسالة عند الجميع: ' . $e->getMessage()], 500);
            }

            if (!$message->revoked_at) {
                $message->update(['revoked_at' => now()]);
                try {
                    event(new \App\Events\CrmRealtimeEvent($message->user_id, 'message.revoked', [
                        'message_id' => $message->id,
                        'external_message_id' => $message->message_id,
                        'conversation_id' => $message->conversation_id,
                        'revoked_at' => $message->revoked_at?->toISOString(),
                    ]));
                } catch (\Throwable $e) {
                    Log::debug('CRM broadcast (revoked) failed: ' . $e->getMessage());
                }
            }

            return response()->json(['success' => true, 'mode' => 'everyone']);
        }

        // "Delete for me" must also reach WhatsApp — emit a deleteMessageForMe
        // app-state mutation so the message drops from the owner's phone and
        // linked devices, not just the CRM row.
        $session = $conversation->session;
        if ($message->message_id && $session) {
            if (!$this->sessionIsLive($session)) {
                return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
            }
            $token = $session->session_token ?: (string) $session->id;
            $msgTs = (int) ($message->timestamp ?: 0);
            try {
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/delete-message-for-me", [
                    'sessionId' => $token,
                    'to' => $this->resolveDestJid($conversation),
                    'messageId' => $message->message_id,
                    'fromMe' => $message->direction === 'outgoing',
                    'timestamp' => $msgTs > 1e11 ? (int) ($msgTs / 1000) : $msgTs,
                    'deleteMedia' => true,
                ]);
                $engineData = $res->json();
                if (!$res->successful() || !($engineData['success'] ?? false)) {
                    $err = $engineData['message'] ?? ('HTTP ' . $res->status());
                    Log::warning("CRM deleteMessage for-me engine rejected: {$err}");
                    return response()->json(['success' => false, 'message' => 'فشل حذف الرسالة: ' . $err], 502);
                }
            } catch (\Throwable $e) {
                Log::error("CRM deleteMessage for-me engine error: " . $e->getMessage());
                return response()->json(['success' => false, 'message' => 'فشل حذف الرسالة: ' . $e->getMessage()], 500);
            }
        }

        $message->delete();
        try {
            event(new \App\Events\CrmRealtimeEvent($conversation->user_id, 'message.deleted', [
                'message_id' => $message->id,
                'conversation_id' => $conversation->id,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (message.deleted) failed: ' . $e->getMessage());
        }

        return response()->json(['success' => true, 'mode' => 'me']);
    }

    /**
     * Edit an outgoing text message in place — protocolMessage{MESSAGE_EDIT}
     * keyed at the original stanza, so the customer's WhatsApp and every
     * linked device swap the bubble text. WhatsApp enforces a ~15-minute
     * window; we mirror it server-side.
     */
    public function editMessage(Request $request)
    {
        $request->validate([
            'message_id' => 'required',
            'conversation_id' => 'required|integer',
            'message' => 'required|string|max:4096',
        ]);

        $allowedSessionIds = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowedSessionIds)
            ->where('id', $request->conversation_id)
            ->firstOrFail();

        $mid = (string) $request->message_id;
        $message = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->where(function ($q) use ($mid) {
                $q->where('message_id', $mid);
                if (ctype_digit($mid)) {
                    $q->orWhere('id', (int) $mid);
                }
            })
            ->whereNull('crm_hidden_at')
            ->firstOrFail();

        if ($locker = $this->conversationLocker($conversation, $request->user())) {
            return $this->lockedResponse($locker);
        }
        if ($message->direction !== 'outgoing' || !$message->message_id) {
            return response()->json(['success' => false, 'message' => 'التعديل متاح على رسائلك المرسلة بس'], 400);
        }
        if ($message->message_type !== 'text' || !$message->message) {
            return response()->json(['success' => false, 'message' => 'التعديل متاح على الرسايل النصية بس'], 400);
        }
        if ($message->revoked_at) {
            return response()->json(['success' => false, 'message' => 'الرسالة دي محذوفة'], 400);
        }
        $sentAt = $message->sent_at ?: $message->timestamp;
        if ($sentAt && $sentAt->diffInMinutes(now()) > 15) {
            return response()->json(['success' => false, 'message' => 'وقت التعديل خلص — واتساب بيسمح بـ 15 دقيقة بس'], 400);
        }

        $newText = trim((string) $request->message);
        if ($newText === '' || $newText === $message->message) {
            return response()->json(['success' => true, 'unchanged' => true]);
        }

        $session = $conversation->session;
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
        }

        $token = $session->session_token ?: (string) $session->id;
        try {
            $editDest = $this->resolveDestJid($conversation);
            $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/edit-message", [
                'sessionId' => $token,
                'to' => $editDest,
                'messageId' => $message->message_id,
                'message' => $newText,
                ...$this->peerLidParams($editDest),
            ]);
            $engineData = $res->json();
            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $err = $engineData['message'] ?? ('HTTP ' . $res->status());
                Log::warning("CRM editMessage engine rejected: {$err}");
                return response()->json(['success' => false, 'message' => 'فشل تعديل الرسالة: ' . $err], 502);
            }
        } catch (\Throwable $e) {
            Log::error("CRM editMessage engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل تعديل الرسالة: ' . $e->getMessage()], 500);
        }

        $message->update([
            'message' => $newText,
            'edited_at' => now(),
        ]);
        try {
            event(new \App\Events\CrmRealtimeEvent($message->user_id, 'message.edited', [
                'message_id' => $message->id,
                'external_message_id' => $message->message_id,
                'conversation_id' => $message->conversation_id,
                'message' => $newText,
                'edited_at' => $message->edited_at?->toISOString(),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (edited) failed: ' . $e->getMessage());
        }

        return response()->json(['success' => true, 'message' => $message->fresh()?->toArray()]);
    }

    /**
     * Forward a stored message to one or more conversations. The engine marks
     * the stanza with contextInfo.isForwarded so WhatsApp shows the
     * "Forwarded" label like the official client.
     */
    public function forwardMessage(Request $request)
    {
        $request->validate([
            'message_id' => 'required_without:message_ids',
            'message_ids' => 'nullable|array|min:1|max:50',
            'target_conversation_ids' => 'required|array|min:1|max:20',
            'target_conversation_ids.*' => 'integer',
        ]);

        $allowed = $this->getAllowedSessionIds();

        $ids = $request->message_ids ?: [$request->message_id];
        // Permission follows the CONVERSATION's session, not the message's —
        // rows whose session row was deleted carry session_id=NULL (re-pairs)
        // and messages sent from the paired phone may stamp a session the
        // agent can't list; both stay forwardable while their chat is visible.
        $sources = WhatsAppMessage::where(function ($q) use ($ids) {
                $q->whereIn('id', $ids)->orWhereIn('message_id', $ids);
            })
            ->whereNull('crm_hidden_at')
            ->whereHas('conversation', fn ($q) => $q->whereIn('session_id', $allowed))
            ->orderBy('id')
            ->get();

        abort_if($sources->isEmpty(), 404, 'الرسائل غير موجودة');

        $targets = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('id', $request->target_conversation_ids)
            ->get();

        // Idempotent forwards: the app passes one client_ref per forward
        // batch — a retry after a failed-looking 500 returns the cached
        // result instead of forwarding the same content a second time.
        $fwdRefKey = null;
        $clientRef = mb_substr(trim((string) $request->input('client_ref', '')), 0, 80);
        if ($clientRef !== '') {
            $fwdRefKey = 'crm_fwd_ref_' . sha1($request->user()->id . '|' . $clientRef);
            try {
                $cached = Cache::get($fwdRefKey);
                if (is_array($cached) && array_key_exists('success', $cached)) {
                    return response()->json($cached);
                }
            } catch (\Throwable $e) { /* cache miss path — proceed */ }
        }

        $results = [];
        foreach ($targets as $conv) {
            // A chat held by a colleague rejects forwarded replies too.
            if ($locker = $this->conversationLocker($conv, $request->user())) {
                foreach ($sources as $source) {
                    $results[] = [
                        'conversation_id' => $conv->id,
                        'source_id' => $source->id,
                        'success' => false,
                        'error' => 'المحادثة مع ' . ($locker->name ?? 'موظف آخر'),
                    ];
                }
                continue;
            }
            foreach ($sources as $source) {
                try {
                    $msg = $this->forwardToConversation($source, $conv, $request->user(), $clientRef);
                    $results[] = ['conversation_id' => $conv->id, 'source_id' => $source->id, 'success' => true, 'message' => $msg];
                } catch (\Throwable $e) {
                    $results[] = ['conversation_id' => $conv->id, 'source_id' => $source->id, 'success' => false, 'error' => $e->getMessage()];
                }
            }
        }

        $ok = collect($results)->where('success')->count();

        $body = [
            'success' => $ok > 0,
            'results' => $results,
            'message' => $ok ? "تم تحويل {$ok} رسالة" : 'فشل التحويل',
        ];
        // Cache only accepted/partially-accepted batches. A failed response
        // must not be replayed for 2 minutes — that used to swallow the user's
        // immediate retry even after WhatsApp reconnected. Same-client-ref
        // retries are still safe without the cache because every target row
        // and engine stanza carries the derived fwd_* idempotency key.
        if ($fwdRefKey && $ok > 0) {
            try { Cache::put($fwdRefKey, $body, 120); } catch (\Throwable $e) {}
        }
        return response()->json($body);
    }

    /**
     * The engine rejected the send BEFORE anything was dispatched: the
     * session was CONNECTING/RECONNECTING/AUTHENTICATING, or the socket died
     * before the stanza was written (device lookup / write). Nothing reached
     * WhatsApp, so retrying the same row + idempotency key is safe.
     * A drop AFTER the stanza was written comes back as SEND_AMBIGUOUS
     * instead and is never auto-retried.
     */
    private function isPreSendSessionDown($res, string $err, ?string $engineCode): bool
    {
        if (strtoupper((string) $engineCode) === 'SESSION_NOT_CONNECTED'
            && in_array($res->status(), [409, 503], true)) {
            return true;
        }
        return $res->status() === 409
            && str_starts_with($err, 'Session is not connected to WhatsApp')
            && preg_match('/state:\s*(CONNECTING|RECONNECTING|AUTHENTICATING)/i', $err) === 1;
    }

    /**
     * Queue a capped same-row retry for a human send that failed before it
     * reached WhatsApp (socket reconnecting, or the recipient's device list
     * came back empty on a healthy socket — the engine re-queries once, this
     * covers the residual). Every hop reuses the row and its idempotency key,
     * so a retry can never mint a second stanza for a sent message.
     */
    public function scheduleMessageRetry(WhatsAppMessage $msgRecord, string $reason): bool
    {
        $payload = is_array($msgRecord->payload) ? $msgRecord->payload : [];
        $count = (int) ($payload['message_retry_count'] ?? 0);
        $max = $reason === 'recipient_unreachable' ? 2 : 6;
        if ($count >= $max) {
            return false;
        }

        $cacheKey = \App\Jobs\RetryCrmMessageJob::scheduledCacheKey($msgRecord->id);
        if (!Cache::add($cacheKey, time(), now()->addMinutes(15))) {
            // A retry is already queued/running — still "in progress" from the
            // caller's perspective.
            return true;
        }

        $next = $count + 1;
        try {
            $msgRecord->update([
                'payload' => array_merge($payload, [
                    'message_retry_count' => $next,
                    'message_retry_reason' => $reason,
                ]),
            ]);
            $delaySeconds = min(60, 6 + ($next * 7));
            \App\Jobs\RetryCrmMessageJob::dispatch($msgRecord->id)->delay(now()->addSeconds($delaySeconds));
            return true;
        } catch (\Throwable $e) {
            Cache::forget($cacheKey);
            Log::warning('CRM message retry scheduling failed: ' . $e->getMessage());
            return false;
        }
    }

    /**
     * Schedule the auto-retry for a pre-dispatch failure and flip the row to
     * "retrying" (🕐) so the agent sees progress instead of a red failure.
     */
    private function maybeScheduleMessageRetry(
        WhatsAppMessage $row,
        $res,
        string $err,
        ?string $engineCode,
        string $channel
    ): bool {
        $reason = null;
        if ($this->isPreSendSessionDown($res, $err, $engineCode)) {
            $reason = 'session_reconnecting';
        } elseif (strtoupper((string) $engineCode) === 'NO_REACHABLE_DEVICES') {
            $reason = 'recipient_unreachable';
        }
        if ($reason === null || !$this->scheduleMessageRetry($row, $reason)) {
            return false;
        }
        $row->update([
            'status' => WhatsAppMessage::STATUS_RETRYING,
            'error_message' => null,
            'failed_at' => null,
        ]);
        Log::info("CRM {$channel} scheduled retry for message {$row->id}: {$reason}");
        app(WhatsAppEngineReconciler::class)->syncConversationAndBroadcast($row);
        return true;
    }

    /**
     * Queue a capped retry chain for a forward that WhatsApp rejected before
     * the send started (the engine's pre-dispatch SESSION_NOT_CONNECTED 409).
     * The count lives on the row payload so retries cannot chain forever even
     * if the user also retries manually; every hop reuses the same row and
     * fwd_* idempotency key.
     */
    public function scheduleForwardRetry(
        WhatsAppMessage $source,
        WhatsAppConversation $conv,
        User $sender,
        ?string $clientRef,
        WhatsAppMessage $msgRecord
    ): bool {
        $payload = is_array($msgRecord->payload) ? $msgRecord->payload : [];
        $count = (int) ($payload['forward_retry_count'] ?? 0);
        if ($count >= 6) {
            return false;
        }

        $cacheKey = \App\Jobs\RetryCrmForwardJob::scheduledCacheKey($msgRecord->id);
        if (!Cache::add($cacheKey, time(), now()->addMinutes(15))) {
            // A retry is already queued/running — from the caller's perspective
            // the forward is still accepted and in progress.
            return true;
        }

        $next = $count + 1;
        try {
            $msgRecord->update([
                'payload' => array_merge($payload, [
                    'forward_retry_count' => $next,
                    'forward_retry_reason' => 'session_reconnecting',
                ]),
            ]);
            $delaySeconds = min(60, 8 + ($next * 7));
            \App\Jobs\RetryCrmForwardJob::dispatch(
                $msgRecord->id,
                $source->id,
                $conv->id,
                $sender->id,
                $clientRef,
            )->delay(now()->addSeconds($delaySeconds));
            return true;
        } catch (\Throwable $e) {
            Cache::forget($cacheKey);
            Log::warning('CRM forward retry scheduling failed: ' . $e->getMessage());
            return false;
        }
    }

    /**
     * Re-send a stored message's content to another conversation as a forward.
     * Public only so RetryCrmForwardJob can re-enter this exact same-row/
     * same-idempotency-key path; Laravel never auto-exposes controller methods.
     */
    public function forwardToConversation(WhatsAppMessage $source, WhatsAppConversation $conv, User $sender, ?string $clientRef = null): WhatsAppMessage
    {
        if ($source->crm_hidden_at || CrmConversationPrivacy::isClearedInactive($conv)) {
            throw new \RuntimeException('المحادثة أو الرسالة غير متاحة في التطبيق');
        }
        $session = $conv->session;
        if (!$session) {
            throw new \RuntimeException('الجهاز غير متصل');
        }
        // Do not hard-stop on the DB status here: it lags socket flaps, and a
        // CONNECTING/RECONNECTING engine 409 is exactly the pre-send failure
        // the capped same-row retry chain below can absorb. The engine remains
        // the authority — truly offline sessions still fail immediately there.
        $this->sessionIsLive($session);

        $token = $session->session_token ?: (string) $session->id;
        $dest = $this->resolveDestJid($conv);
        // Group jids carry hyphens in the user part — require only a
        // non-empty user@domain form.
        if (!preg_match('/^[^@]+@[^@]+$/', (string) $dest)) {
            throw new \RuntimeException('عنوان المحادثة غير صالح — لا يمكن التحويل');
        }

        $type = $source->message_type ?: 'text';
        $label = $source->message ?: '';

        // Engine idempotency key: one logical forward (batch ref + target +
        // source) may only ever emit one stanza, however many times it retries.
        $idemToken = is_string($clientRef) && trim($clientRef) !== ''
            ? 'fwd_' . sha1(trim($clientRef) . '|' . $conv->id . '|' . $source->id)
            : 'fwd_' . (string) Str::uuid();
        $reconciler = app(WhatsAppEngineReconciler::class);

        $existing = WhatsAppMessage::where('session_id', $session->id)
            ->where('idempotency_key', $idemToken)
            ->first();
        if ($existing) {
            $state = $reconciler->reconcile($existing, 'crm_forward');
            if ($state === 'already_sent') {
                $existing->loadMissing('sentBy:id,name');
                return $existing;
            }
            if ($state === 'in_flight') {
                throw new \RuntimeException('التحويل قيد الإرسال بالفعل');
            }
        }

        $isTextForward = $type === 'text' || !in_array($type, ['image', 'video', 'audio', 'voice', 'document', 'sticker']);
        $mediaUrl = $isTextForward ? null : ($source->media_url ?: $this->resolveLazyMediaUrl($source));
        if (!$isTextForward && !$mediaUrl) {
            throw new \RuntimeException('الوسائط غير متوفرة للتحويل');
        }

        $msgRecord = $existing;
        if (!$msgRecord) {
            $msgRecord = WhatsAppMessage::create([
                'user_id' => $conv->user_id,
                'sent_by_user_id' => $sender->id,
                'session_id' => $session->id,
                'conversation_id' => $conv->id,
                'from' => $session->phone_number,
                'to' => $dest,
                'message' => $label ?: "[{$type}]",
                'media_url' => $mediaUrl ?: $source->media_url,
                'media_caption' => $source->media_caption,
                'media_mime_type' => $source->media_mime_type,
                'media_size' => $source->media_size,
                'media_meta' => $source->media_meta,
                'message_type' => $type,
                'is_forwarded' => true,
                'message_id' => null,
                'idempotency_key' => $idemToken,
                'direction' => 'outgoing',
                'origin' => WhatsAppMessage::ORIGIN_CRM_FORWARD,
                'status' => WhatsAppMessage::STATUS_PENDING,
                'sent_at' => now(),
                'timestamp' => now(),
            ]);
        } else {
            $msgRecord->update(['status' => WhatsAppMessage::STATUS_PENDING, 'error_message' => null, 'failed_at' => null]);
        }

        $attempt = WhatsAppSendAttempt::start($msgRecord->id, 'crm_forward', $idemToken);
        $alreadyPromoted = false;
        $retryScheduled = false;

        try {
            if ($isTextForward) {
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-message", array_filter([
                    'sessionId' => $token,
                    'to' => $dest,
                    'message' => $label,
                    'type' => 'text',
                    'forwarded' => true,
                    'clientMessageId' => $idemToken,
                    ...$this->peerLidParams($dest),
                ], fn ($v) => $v !== null));
                $engineData = $res->json();
            } else {
                $content = null;
                if (str_starts_with($mediaUrl, 'http')) {
                    $content = $mediaUrl; // engine resolves http(s) itself
                } else {
                    $rel = ltrim($mediaUrl, '/');
                    $path = public_path($rel);
                    if (!is_file($path)) {
                        $alt = '/var/www/Wavixa/backend/public/' . $rel;
                        if (is_file($alt)) {
                            $path = $alt;
                        }
                    }
                    if (!is_file($path) && ($healed = $this->resolveLazyMediaUrl($source))) {
                        $mediaUrl = $healed;
                        if (str_starts_with($mediaUrl, 'http')) {
                            $content = $mediaUrl;
                        } else {
                            $rel = ltrim($mediaUrl, '/');
                            $path = public_path($rel);
                            if (!is_file($path)) {
                                $alt = '/var/www/Wavixa/backend/public/' . $rel;
                                if (is_file($alt)) {
                                    $path = $alt;
                                }
                            }
                        }
                    }
                    if (!$content && !is_file($path)) {
                        throw new \RuntimeException('ملف الوسائط غير موجود على الخادم');
                    }
                    if (!$content) {
                        $mime = explode(';', (string) ($source->media_mime_type ?: 'application/octet-stream'))[0];
                        $content = 'data:' . $mime . ';base64,' . base64_encode(file_get_contents($path));
                    }
                }

                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-media", array_filter([
                    'sessionId' => $token,
                    'to' => $dest,
                    'type' => $type,
                    'content' => $content,
                    'caption' => $source->media_caption,
                    'fileName' => $source->media_meta['fileName'] ?? null,
                    'mimeType' => $source->media_mime_type,
                    'seconds' => $source->media_meta['seconds'] ?? null,
                    'forwarded' => true,
                    'clientMessageId' => $idemToken,
                    ...$this->peerLidParams($dest),
                ], fn ($v) => $v !== null));
                $engineData = $res->json();
            }

            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $err = (string) ($engineData['message'] ?? ('HTTP ' . $res->status()));
                $kind = WhatsAppEngineReconciler::classifyResponse($res);
                if ($kind === 'in_flight') {
                    $attempt?->finish('in_flight', ['http_status' => $res->status(), 'error_message' => $err]);
                    throw new \RuntimeException('التحويل قيد الإرسال بالفعل');
                }
                if ($kind === 'ambiguous') {
                    if ($reconciler->reconcile($msgRecord, 'crm_forward') === 'already_sent') {
                        $msgRecord = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                        $attempt?->finish('deduped', ['http_status' => $res->status(), 'external_message_id' => $msgRecord->message_id]);
                        $alreadyPromoted = true;
                    } else {
                        $msgRecord->update(['status' => WhatsAppMessage::STATUS_AMBIGUOUS, 'error_message' => 'انتهت مهلة الانتظار — جاري التحقق من الإرسال']);
                        $reconciler->syncConversationAndBroadcast($msgRecord);
                        $attempt?->finish('ambiguous', ['http_status' => $res->status(), 'error_message' => $err]);
                        throw new \RuntimeException('انتهت مهلة الاستجابة — جاري التأكد من التحويل');
                    }
                } else {
                    $engineCode = strtoupper((string) ($engineData['code'] ?? ''));
                    // HTTP 409 SESSION_NOT_CONNECTED is emitted by the engine
                    // before it even acquires the idempotency token, so this is
                    // the one failure class that is safe to retry automatically.
                    // Timeouts/connection-loss-after-write stay ambiguous and
                    // are never auto-retried.
                    $preSendSessionDown = $this->isPreSendSessionDown($res, $err, $engineCode);
                    if ($kind === 'transient' && $preSendSessionDown && $this->scheduleForwardRetry($source, $conv, $sender, $clientRef, $msgRecord)) {
                        $msgRecord->update([
                            'status' => WhatsAppMessage::STATUS_RETRYING,
                            'error_message' => null,
                            'failed_at' => null,
                        ]);
                        $attempt?->finish('failed_transient', ['http_status' => $res->status(), 'error_message' => $err]);
                        $retryScheduled = true;
                    } else {
                        $msgRecord->update(['status' => WhatsAppMessage::STATUS_FAILED, 'failed_at' => now(), 'error_message' => mb_substr($err, 0, 500)]);
                        $attempt?->finish($kind === 'transient' ? 'failed_transient' : 'failed_definite', ['http_status' => $res->status(), 'error_message' => $err]);
                        throw new \RuntimeException($err);
                    }
                }
            }

            if (!$alreadyPromoted && !$retryScheduled) {
                $messageId = $engineData['messageId'] ?? ('fwd_' . uniqid());
                $msgRecord = $reconciler->promoteSentRow($msgRecord, $messageId, [
                    'conversation_id' => $conv->id,
                    'sent_by_user_id' => $sender->id,
                    'origin' => WhatsAppMessage::ORIGIN_CRM_FORWARD,
                    'idempotency_key' => $idemToken,
                    'is_forwarded' => true,
                ]);
                $attempt?->finish(!empty($engineData['deduped']) ? 'deduped' : 'accepted', [
                    'http_status' => $res->status(),
                    'external_message_id' => $msgRecord->message_id,
                ]);
            }
        } catch (\Throwable $e) {
            $recState = $reconciler->reconcile($msgRecord, 'crm_forward');
            if ($recState === 'already_sent') {
                $msgRecord = $msgRecord->fresh('sentBy:id,name') ?? $msgRecord;
                $attempt?->finish('deduped', ['external_message_id' => $msgRecord->message_id, 'error_message' => $e->getMessage()]);
            } elseif ($msgRecord->status === WhatsAppMessage::STATUS_PENDING) {
                $kind = WhatsAppEngineReconciler::classifyThrowable($e);
                $msgRecord->update([
                    'status' => $kind === 'ambiguous' ? WhatsAppMessage::STATUS_AMBIGUOUS : WhatsAppMessage::STATUS_FAILED,
                    'error_message' => mb_substr($e->getMessage(), 0, 500),
                ]);
                if ($kind !== 'ambiguous') {
                    $msgRecord->update(['failed_at' => now()]);
                }
                $attempt?->finish($kind === 'ambiguous' ? 'ambiguous' : 'failed_definite', ['error_message' => $e->getMessage()]);
                throw $e;
            } else {
                throw $e;
            }
        }

        $msgRecord?->loadMissing('sentBy:id,name');

        \App\Services\ExpoPushService::clearConversation($sender->id, $conv->id);

        $conv->update(array_merge([
            'last_message' => $label ?: "[{$type}]",
            'last_message_type' => $type,
            'last_message_direction' => 'outgoing',
            'last_message_status' => $retryScheduled ? WhatsAppMessage::STATUS_RETRYING : 'sent',
            'last_message_at' => now(),
            'last_outgoing_user_id' => $sender->id,
            'unread_count' => 0,
        ], $this->humanSendReopenPatch($conv)));

        // Forwarding into this chat is an outgoing send — mirror the cleared
        // unread badge to the owner's phone too.
        $this->sendReadReceipts($conv);

        try {
            event(new \App\Events\CrmRealtimeEvent($conv->user_id, 'message.new', [
                'session_id' => $session->id,
                'conversation_id' => $conv->id,
                'conversation' => array_merge(
                    $conv->only([
                        'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                        'contact_avatar', 'last_message', 'last_message_at',
                        'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                        'assigned_agent_id', 'assigned_at', 'resolved_at', 'resolved_by',
                        'last_outgoing_user_id',
                    ]),
                    ['last_outgoing_user' => ['id' => $sender->id, 'name' => $sender->name]]
                ),
                'message' => $msgRecord->toArray(),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (forward) failed: ' . $e->getMessage());
        }

        $this->audit('message.forward', ['source' => $source->id], $conv->id, $session->id, $msgRecord->id);

        return $msgRecord;
    }

    /**
     * Rename the contact for a conversation — the agent's saved label wins
     * over the synced WhatsApp name everywhere in the CRM.
     */
    public function renameConversation(Request $request, $id)
    {
        $request->validate(['name' => 'required|string|max:120']);

        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();

        $conversation->update(['contact_name' => trim($request->name)]);

        try {
            event(new \App\Events\CrmRealtimeEvent($conversation->user_id, 'conversation.update', [
                'session_id' => $conversation->session_id,
                'conversation_id' => $conversation->id,
                'conversation' => $conversation->only([
                    'id', 'session_id', 'contact_jid', 'contact_name', 'contact_phone',
                    'contact_avatar', 'last_message', 'last_message_at',
                    'last_message_direction', 'last_message_type', 'last_message_status', 'unread_count', 'is_pinned',
                ]),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (rename) failed: ' . $e->getMessage());
        }

        return response()->json([
            'success' => true,
            'conversation' => $conversation,
        ]);
    }

    /**
     * Live group roster for the group-info panel: current participants with
     * admin flags from the engine's w:g2 metadata query, plus the stored
     * "past participants" (who left / was removed — history-sync, ~60 days).
     * Member names resolve against this team's known conversations.
     */
    public function getGroupMembers(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();

        if (!str_ends_with((string) $conversation->contact_jid, '@g.us')) {
            return response()->json(['success' => false, 'message' => 'دي مش محادثة جروب'], 422);
        }

        $session = $conversation->session;
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل'], 400);
        }

        $token = $session->session_token ?: (string) $session->id;
        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/group/metadata", [
                'sessionId' => $token,
                'jid' => $conversation->contact_jid,
            ]);
            $meta = $res->json();
            if (!$res->successful() || !($meta['success'] ?? false)) {
                return response()->json([
                    'success' => false,
                    'message' => 'تعذر جلب أعضاء الجروب: ' . ($meta['message'] ?? ('HTTP ' . $res->status())),
                ], 502);
            }
        } catch (\Throwable $e) {
            Log::error("CRM getGroupMembers engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'تعذر جلب أعضاء الجروب: ' . $e->getMessage()], 500);
        }

        $members = collect($meta['participants'] ?? []);

        // Member names: every known JID form (pn / lid / device-suffixed)
        // maps to the contact name this team stores on its 1:1 chats.
        $jids = $members
            ->flatMap(fn ($m) => [$m['jid'] ?? null, $m['pn'] ?? null, $m['lid'] ?? null])
            ->merge(collect($conversation->group_past_participants ?? [])->pluck('jid'))
            ->filter()
            ->map(fn ($j) => preg_replace('/:\d+@/', '@', (string) $j))
            ->unique()->values();

        // LID->PN: stored mappings first, then a live usync resolve for the
        // rest — a bare "LID xxx" label is useless to the agent.
        $lidToPn = DB::table('whatsapp_lid_mappings')->pluck('pn', 'lid')->toArray();
        $missingLids = $jids
            ->filter(fn ($j) => str_ends_with($j, '@lid') && !isset($lidToPn[$j]))
            ->values()->all();
        if ($missingLids) {
            try {
                $lr = $this->engineClient()->post("{$this->engineUrl}/internal/lid/resolve", [
                    'sessionId' => $token,
                    'jids' => $missingLids,
                ]);
                foreach (($lr->json('mappings') ?: []) as $queried => $counterpart) {
                    if (str_ends_with($queried, '@lid') && str_ends_with((string) $counterpart, '@s.whatsapp.net')) {
                        $lidToPn[$queried] = $counterpart;
                        DB::table('whatsapp_lid_mappings')->updateOrInsert(
                            ['lid' => $queried],
                            ['pn' => $counterpart, 'updated_at' => now(), 'created_at' => now()]
                        );
                    }
                }
            } catch (\Throwable $e) { /* best effort */ }
        }
        $pnToLid = array_flip($lidToPn);
        $memberPns = $jids->map(fn ($j) => $lidToPn[$j] ?? (str_ends_with($j, '@s.whatsapp.net') ? $j : null))->filter()->values();

        $names = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('contact_jid', $jids->merge($memberPns)->unique()->values())
            ->pluck('contact_name', 'contact_jid');
        // The owner's synced address book + pushnames — same precedence the
        // group-bubble sender label uses.
        $tails = $memberPns->map(fn ($p) => substr(preg_replace('/\D/', '', $p), -10))->unique()->values();
        $book = \App\Models\CrmContact::where('owner_id', $conversation->user_id)
            ->whereIn('phone_tail', $tails)->pluck('name', 'phone_tail');
        $push = \Illuminate\Support\Facades\Schema::hasTable('whatsapp_pushnames')
            ? DB::table('whatsapp_pushnames')->whereIn('jid', $memberPns)->pluck('pushname', 'jid')
            : collect();

        $resolveName = function (...$forms) use ($names, $pnToLid, $lidToPn, $book, $push) {
            foreach (array_filter($forms) as $j) {
                $j = preg_replace('/:\d+@/', '@', (string) $j);
                $pnJ = $lidToPn[$j] ?? (str_ends_with($j, '@s.whatsapp.net') ? $j : null);
                foreach ([$j, $pnToLid[$j] ?? null, $pnJ] as $alt) {
                    if ($alt && ($n = $names[$alt] ?? null)) return $n;
                }
                if ($pnJ && ($n = $book[substr(preg_replace('/\D/', '', $pnJ), -10)] ?? null)) return $n;
                if ($pnJ && ($n = $push[$pnJ] ?? null)) return $n;
            }
            return null;
        };

        $digits = fn ($jid) => $jid ? preg_replace('/\D/', '', explode('@', (string) $jid)[0]) : null;
        $members = $members->map(function ($m) use ($resolveName, $digits, $lidToPn) {
            $jid = preg_replace('/:\d+@/', '@', (string) ($m['jid'] ?? ''));
            $pn = !empty($m['pn']) ? preg_replace('/:\d+@/', '@', (string) $m['pn']) : null;
            $lid = !empty($m['lid']) ? preg_replace('/:\d+@/', '@', (string) $m['lid']) : null;
            $lidJid = $lid ?: (str_ends_with($jid, '@lid') ? $jid : null);
            // PN attr wins; then the stored/live-resolved LID->PN mapping.
            $pnJid = $pn
                ?: (str_ends_with($jid, '@s.whatsapp.net') ? $jid : null)
                ?: ($lidJid ? ($lidToPn[$lidJid] ?? null) : null);
            return [
                'jid' => $jid,
                'phone' => $pnJid ? $digits($pnJid) : null,
                'lid' => $lid ? $digits($lid) : (str_ends_with($jid, '@lid') ? $digits($jid) : null),
                'name' => $resolveName($jid, $pn, $lid),
                'admin' => !empty($m['admin']),
                'superadmin' => !empty($m['superadmin']),
            ];
        })->sortByDesc('admin')->values()->all();

        $past = collect($conversation->group_past_participants ?? [])->map(function ($p) use ($resolveName, $digits) {
            $jid = preg_replace('/:\d+@/', '@', (string) ($p['jid'] ?? ''));
            return [
                'jid' => $jid,
                'phone' => str_ends_with($jid, '@s.whatsapp.net') ? $digits($jid) : null,
                'lid' => str_ends_with($jid, '@lid') ? $digits($jid) : null,
                'name' => $resolveName($jid),
                'leave_reason' => (int) ($p['leave_reason'] ?? 0), // 0 غادر بنفسه، 1 اتشال
                'leave_ts' => (int) ($p['leave_ts'] ?? 0),
            ];
        })->values()->all();

        return response()->json([
            'success' => true,
            'subject' => $meta['subject'] ?? $conversation->contact_name,
            'owner' => $meta['owner'] ?? null,
            'created_at' => $meta['createdAt'] ?? null,
            'announce' => $meta['announce'] ?? null,
            'restrict' => $meta['restrict'] ?? null,
            'ephemeral' => $meta['ephemeralExpiration'] ?? null,
            'member_add_mode' => $meta['memberAddMode'] ?? null,
            'join_approval' => $meta['joinApprovalMode'] ?? null,
            'members' => $members,
            'past' => $past,
        ]);
    }

    /**
     * End (resolve) a conversation: stamps a "مكتمل" badge and optionally
     * stores the agent's star-rating + note. The assignment is kept on
     * purpose — a chat an agent handled stays THEIRS through the
     * resolve→reopen cycle, or every reopened chat would fall back into the
     * shared pool and surface on every teammate's board (the "كل الشاتات
     * بتظهر لكل الموظفين" complaint).
     */
    public function resolveConversation(Request $request, $id)
    {
        $request->validate([
            'rating' => 'nullable|integer|min:1|max:5',
            'note' => 'nullable|string|max:2000',
        ]);

        $user = $request->user();
        $conversation = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->where('id', $id)
            ->firstOrFail();

        // Only the holding agent or an owner may close the chat.
        if ($locker = $this->conversationLocker($conversation, $user)) {
            return $this->lockedResponse($locker);
        }

        \App\Services\ExpoPushService::clearConversation($user->id, $conversation->id);

        $conversation->forceFill([
            'resolved_at' => now(),
            'resolved_by' => $user->id,
            'unread_count' => 0,
            'rating' => $request->input('rating'),
            'rating_note' => $request->input('note'),
            // The pending handoff badge dies with the assignment; the count
            // stays for the transfers-per-chat stat.
            'transferred_by' => null,
            'transferred_at' => null,
            // claim → resolve duration for the avg handle-time stat.
            'handle_seconds' => $conversation->assigned_at
                ? max(0, now()->diffInSeconds($conversation->assigned_at))
                : null,
        ])->save();

        // Resolving zeroes the badge here — mirror it to the phone so the
        // chat isn't left unread on WhatsApp itself.
        $this->sendReadReceipts($conversation);

        $this->audit('conversation.resolve', [
            'rating' => $request->input('rating'),
            'note' => mb_substr((string) $request->input('note'), 0, 300),
        ], $conversation->id, $conversation->session_id);
        $this->broadcastConversation($conversation);

        return response()->json([
            'success' => true,
            'conversation' => $conversation->fresh(['assignedAgent:id,name', 'resolvedBy:id,name']),
        ]);
    }

    /**
     * Agent picks up an available conversation ("استلام"). Atomic — two
     * agents racing the same chat: exactly one wins, everyone else gets the
     * lock error while the broadcast drops it from their pool.
     */
    public function claimConversation(Request $request, $id)
    {
        $user = $request->user();
        $conversation = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->where('id', $id)
            ->firstOrFail();

        if ($err = $this->attemptClaim($conversation, $user)) {
            return $this->claimErrorResponse($err);
        }

        $this->audit('conversation.claim', [], $conversation->id, $conversation->session_id);

        return response()->json([
            'success' => true,
            'conversation' => $conversation->fresh([
                'assignedAgent:id,name', 'resolvedBy:id,name', 'transferredBy:id,name',
            ]),
        ]);
    }

    /**
     * Hand a conversation to another team member ("تحويل"). The holding
     * agent may pass their own chat; the owner may move any chat — and may
     * deliberately overload a teammate (the response flags it). Atomic: the
     * chat can't be lost mid-handoff and a full colleague rejects the
     * transfer cleanly instead of half-assigning.
     */
    public function transferConversation(Request $request, $id)
    {
        $request->validate(['agent_id' => 'required|integer']);

        $user = $request->user();
        $owner = $this->resolveOwner();
        $targetId = (int) $request->agent_id;

        // The receiver must be a live member of this team — owner included.
        $target = $targetId === $owner->id
            ? $owner
            : User::where('id', $targetId)->where('crm_parent_id', $owner->id)->first();
        if (!$target || in_array($target->status, ['inactive', 'suspended'], true)) {
            return response()->json(['success' => false, 'message' => 'الموظف المطلوب غير متاح'], 422);
        }

        $allowed = $this->getAllowedSessionIds();
        $capLock = 'crm_cap_' . $targetId;
        \DB::select('SELECT GET_LOCK(?, 8)', [$capLock]);

        try {
            $result = \DB::transaction(function () use ($id, $allowed, $user, $target, $targetId) {
                $conv = WhatsAppConversation::whereIn('session_id', $allowed)
                    ->where('id', $id)
                    ->lockForUpdate()
                    ->first();
                if (!$conv) {
                    return ['http' => 404, 'message' => 'المحادثة غير موجودة'];
                }
                if ($conv->assigned_agent_id === $targetId && !$conv->resolved_at) {
                    return ['http' => 422, 'message' => 'المحادثة مع ' . $target->name . ' بالفعل'];
                }
                // An agent may only hand off a chat they personally hold.
                if ($user->crm_role === 'agent' && $conv->assigned_agent_id !== $user->id) {
                    return ['http' => 423, 'message' => 'المحادثة دي مش معاك — مش هتقدر تحولها'];
                }
                $overCap = $target->crm_role === 'agent'
                    && $this->activeChatsCount($targetId) >= $this->agentChatCap($target);
                if ($overCap && $user->crm_role === 'agent') {
                    return ['http' => 409, 'code' => 'TARGET_FULL',
                        'message' => $target->name . ' وصل للحد الأقصى (' . $this->agentChatCap($target) . ' محادثات) — اختار موظف تاني'];
                }
                $conv->forceFill([
                    'assigned_agent_id' => $targetId,
                    'assigned_at' => now(),
                    // A handed-off chat is live work again for the receiver.
                    'resolved_at' => null,
                    'resolved_by' => null,
                    'transferred_by' => $user->id,
                    'transferred_at' => now(),
                    'transfer_count' => ($conv->transfer_count ?? 0) + 1,
                    // Floats to the top of the receiver's queue.
                    'last_message_at' => now(),
                ])->save();
                return ['http' => 200, 'conversation' => $conv, 'over_capacity' => $overCap];
            }, 3); // deadlocks on the lock race retry automatically
        } finally {
            \DB::select('SELECT RELEASE_LOCK(?)', [$capLock]);
        }

        if (($result['http'] ?? 500) !== 200) {
            return response()->json([
                'success' => false,
                'message' => $result['message'] ?? 'فشل التحويل',
                'code' => $result['code'] ?? null,
            ], $result['http'] ?? 500);
        }

        $conv = $result['conversation'];

        $this->audit('conversation.transfer', [
            'from_agent_id' => $user->id,
            'from_agent_name' => $user->name,
            'to_agent_id' => $target->id,
            'to_agent_name' => $target->name,
        ], $conv->id, $conv->session_id);

        $this->broadcastConversation($conv);
        $this->broadcastTransfer($conv, $user, $target);

        return response()->json([
            'success' => true,
            'message' => 'تم تحويل المحادثة إلى ' . $target->name,
            'conversation' => $conv->fresh([
                'assignedAgent:id,name', 'resolvedBy:id,name', 'transferredBy:id,name',
            ]),
            'over_capacity' => $result['over_capacity'] ?? false,
        ]);
    }

    /** Push a "chat was handed to you" ping to the whole team channel. */
    private function broadcastTransfer(WhatsAppConversation $conversation, User $from, User $to): void
    {
        try {
            event(new \App\Events\CrmRealtimeEvent($conversation->user_id, 'conversation.transferred', [
                'conversation_id' => $conversation->id,
                'from_agent' => ['id' => $from->id, 'name' => $from->name],
                'to_agent' => ['id' => $to->id, 'name' => $to->name],
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (transfer) failed: ' . $e->getMessage());
        }
    }

    /**
     * Reopen a resolved conversation — it goes back to the shared pool
     * (unassigned) so any agent can claim it. Owners may reopen anything;
     * an agent may reopen only a chat they closed themselves. (A fresh
     * incoming customer message already reopens chats automatically.)
     */
    public function reopenConversation(Request $request, $id)
    {
        $user = $request->user();
        $conversation = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->where('id', $id)
            ->firstOrFail();

        if (!$conversation->resolved_at) {
            return response()->json([
                'success' => true,
                'message' => 'المحادثة مفتوحة بالفعل',
                'conversation' => $conversation->fresh([
                    'assignedAgent:id,name', 'resolvedBy:id,name', 'transferredBy:id,name',
                ]),
            ]);
        }

        if ($user->crm_role === 'agent' && $conversation->resolved_by !== $user->id) {
            return response()->json([
                'success' => false,
                'message' => 'غير مسموح — الموظف اللي قفل الشات هو اللي يقدر يفتحه',
            ], 403);
        }

        // Reopening hands the chat back to whoever was handling it — the
        // assignment survives the resolve→reopen cycle (mirrors the webhook
        // reopen which never touches it).
        $conversation->forceFill([
            'resolved_at' => null,
            'resolved_by' => null,
            'transferred_by' => null,
            'transferred_at' => null,
        ])->save();

        $this->audit('conversation.reopen', [], $conversation->id, $conversation->session_id);
        $this->broadcastConversation($conversation);

        return response()->json([
            'success' => true,
            'message' => 'تم إعادة فتح المحادثة — رجعت لقائمة الشاتات المتاحة',
            'conversation' => $conversation->fresh([
                'assignedAgent:id,name', 'resolvedBy:id,name', 'transferredBy:id,name',
            ]),
        ]);
    }

    /**
     * Per-user conversation mute. The app's local (AsyncStorage) mute only
     * hid the badge + foreground ding on ONE device; this row lets the
     * webhook skip muted users when fanning out push notifications — a
     * muted chat must stay silent on every channel.
     */
    public function muteConversation(Request $request, $id)
    {
        $request->validate([
            'muted' => 'required|boolean',
            'until' => 'nullable|date',
        ]);

        $user = $request->user();
        $conversation = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->where('id', $id)
            ->firstOrFail();

        $now = now();
        // The same chat can exist as several rows (session/LID twins) — the
        // mute must cover every sibling or pushes keep arriving on the twin.
        $sibIds = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->where('contact_jid', $conversation->contact_jid)
            ->pluck('id');
        if ($request->boolean('muted')) {
            $until = $request->filled('until') ? $request->date('until') : null;
            foreach ($sibIds as $cid) {
                \DB::table('crm_conversation_mutes')->updateOrInsert(
                    ['conversation_id' => $cid, 'user_id' => $user->id],
                    [
                        'muted_until' => $until,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]
                );
            }
        } else {
            \DB::table('crm_conversation_mutes')
                ->whereIn('conversation_id', $sibIds)
                ->where('user_id', $user->id)
                ->delete();
        }

        return response()->json(['success' => true, 'is_muted' => $request->boolean('muted')]);
    }

    /**
     * Per-user «تميّز بصورة» — upload an image that replaces the contact's
     * profile picture for THIS user only (colleagues keep the real avatar).
     * The pick is normalized to a 320² jpeg exactly like a WhatsApp profile
     * pic, written on every session/LID twin row like mutes, and served
     * through streamAvatar so every avatar render shows it with no marker.
     */
    public function setConversationAvatar(Request $request, int $id)
    {
        $request->validate([
            'avatar' => 'required|image|mimes:jpeg,png,jpg,webp,gif|max:8192',
        ]);

        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();
        if (!$conversation->contact_jid) {
            return response()->json(['success' => false, 'message' => 'No contact on this chat'], 422);
        }

        $src = @imagecreatefromstring((string) file_get_contents($request->file('avatar')->getRealPath()));
        if (!$src) {
            return response()->json(['success' => false, 'message' => 'Invalid image'], 422);
        }
        $w = imagesx($src);
        $h = imagesy($src);
        $side = max(1, min($w, $h));
        $dst = imagecreatetruecolor(320, 320);
        imagecopyresampled($dst, $src, 0, 0, (int) (($w - $side) / 2), (int) (($h - $side) / 2), 320, 320, $side, $side);

        // Timestamped filename — re-picking the same image must still bust
        // the client image cache (the marker hashes image_path).
        $path = "avatars/custom/{$user->id}/" . sha1((string) $conversation->contact_jid) . '-' . time() . '.jpg';
        $abs = storage_path('app/' . $path);
        if (!is_dir(dirname($abs))) {
            mkdir(dirname($abs), 0755, true);
        }
        imagejpeg($dst, $abs, 88);
        imagedestroy($dst);
        imagedestroy($src);

        $now = now();
        // Same chat can exist as several rows (session/LID twins) — the mark
        // covers every sibling, mirroring the mute fan-out.
        $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('contact_jid', $conversation->contact_jid)
            ->pluck('id');
        foreach ($sibIds as $cid) {
            \DB::table('crm_conversation_custom_avatars')->updateOrInsert(
                ['conversation_id' => $cid, 'user_id' => $user->id],
                ['image_path' => $path, 'created_at' => $now, 'updated_at' => $now]
            );
        }
        $this->gcCustomAvatarFiles($user->id);

        return response()->json(['success' => true, 'custom_avatar' => $path]);
    }

    /**
     * Remove the per-user «تميّز بصورة» — the contact's real WhatsApp
     * profile picture comes back for this user.
     */
    public function removeConversationAvatar(Request $request, int $id)
    {
        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();

        $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('contact_jid', $conversation->contact_jid)
            ->pluck('id');
        $this->deleteCustomAvatarRows($user->id, $sibIds);

        return response()->json(['success' => true]);
    }

    /**
     * Bulk «تميّز بصورة» — one picked image applied to every selected chat
     * for this user. A single upload is normalized once, stored as one
     * shared file, and every conversation's twin rows point at it (identical
     * image everywhere — exactly like one profile picture on all of them).
     */
    public function setConversationsAvatarBulk(Request $request)
    {
        $request->validate([
            'avatar' => 'required|image|mimes:jpeg,png,jpg,webp,gif|max:8192',
            'conversation_ids' => 'required|array|min:1|max:200',
            'conversation_ids.*' => 'integer',
        ]);

        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $convs = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('id', $request->input('conversation_ids'))
            ->get();
        if ($convs->isEmpty()) {
            return response()->json(['success' => false, 'message' => 'No conversations'], 404);
        }

        $src = @imagecreatefromstring((string) file_get_contents($request->file('avatar')->getRealPath()));
        if (!$src) {
            return response()->json(['success' => false, 'message' => 'Invalid image'], 422);
        }
        $w = imagesx($src);
        $h = imagesy($src);
        $side = max(1, min($w, $h));
        $dst = imagecreatetruecolor(320, 320);
        imagecopyresampled($dst, $src, 0, 0, (int) (($w - $side) / 2), (int) (($h - $side) / 2), 320, 320, $side, $side);

        $path = "avatars/custom/{$user->id}/bulk-" . time() . '-' . bin2hex(random_bytes(4)) . '.jpg';
        $abs = storage_path('app/' . $path);
        if (!is_dir(dirname($abs))) {
            mkdir(dirname($abs), 0755, true);
        }
        imagejpeg($dst, $abs, 88);
        imagedestroy($dst);
        imagedestroy($src);

        $now = now();
        foreach ($convs as $conv) {
            if (!$conv->contact_jid) continue;
            $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
                ->where('contact_jid', $conv->contact_jid)
                ->pluck('id');
            foreach ($sibIds as $cid) {
                \DB::table('crm_conversation_custom_avatars')->updateOrInsert(
                    ['conversation_id' => $cid, 'user_id' => $user->id],
                    ['image_path' => $path, 'created_at' => $now, 'updated_at' => $now]
                );
            }
        }
        // Clean files no row still points at (a bulk path may be shared by
        // several chats — never unlink a path other rows still reference).
        $this->gcCustomAvatarFiles($user->id);

        return response()->json(['success' => true, 'custom_avatar' => $path]);
    }

    /** Bulk removal — the selected chats return to their real avatars. */
    public function removeConversationsAvatarBulk(Request $request)
    {
        $request->validate([
            'conversation_ids' => 'required|array|min:1|max:500',
            'conversation_ids.*' => 'integer',
        ]);

        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $convs = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('id', $request->input('conversation_ids'))
            ->pluck('contact_jid');
        $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('contact_jid', $convs)
            ->pluck('id');
        $this->deleteCustomAvatarRows($user->id, $sibIds);

        return response()->json(['success' => true]);
    }

    /** Delete this user's avatar rows on the given conv ids, then GC files. */
    private function deleteCustomAvatarRows(int $userId, $convIds): void
    {
        \DB::table('crm_conversation_custom_avatars')
            ->whereIn('conversation_id', $convIds)
            ->where('user_id', $userId)
            ->delete();
        $this->gcCustomAvatarFiles($userId);
    }

    /** Unlink custom-avatar files no remaining row of this user references. */
    private function gcCustomAvatarFiles(int $userId): void
    {
        $referenced = \DB::table('crm_conversation_custom_avatars as ca')
            ->join('whatsapp_conversations as c', 'c.id', '=', 'ca.conversation_id')
            ->where('ca.user_id', $userId)
            ->pluck('ca.image_path')
            ->unique();
        $dir = storage_path("app/avatars/custom/{$userId}");
        if (!is_dir($dir)) return;
        foreach (glob($dir . '/*.jpg') ?: [] as $f) {
            $rel = "avatars/custom/{$userId}/" . basename($f);
            if (!$referenced->contains($rel)) {
                @unlink($f);
            }
        }
    }

    /**
     * Bulk mute upload — the app ships its pre-server local mutes (and any
     * made while offline) once per auth. Additive only: a mute is never
     * removed here so another device's unmute can't be clobbered by a stale
     * phone. Each mute lands on every twin row sharing the contact_jid.
     */
    public function syncConversationMutes(Request $request)
    {
        $request->validate([
            'mutes' => 'present|array|max:1000',
            'mutes.*.conversation_id' => 'required|integer',
            'mutes.*.muted_until' => 'nullable|date',
        ]);

        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $now = now();
        $synced = 0;

        foreach ((array) $request->input('mutes', []) as $m) {
            $conv = WhatsAppConversation::whereIn('session_id', $allowed)
                ->find((int) ($m['conversation_id'] ?? 0));
            if (!$conv) continue;
            $until = !empty($m['muted_until']) ? \Carbon\Carbon::parse($m['muted_until']) : null;
            if ($until && $until->lte($now)) continue;
            $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
                ->where('contact_jid', $conv->contact_jid)
                ->pluck('id');
            foreach ($sibIds as $cid) {
                \DB::table('crm_conversation_mutes')->updateOrInsert(
                    ['conversation_id' => $cid, 'user_id' => $user->id],
                    [
                        'muted_until' => $until,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]
                );
                $synced++;
            }
        }

        return response()->json(['success' => true, 'synced' => $synced]);
    }

    /**
     * Per-user "mark as unread" — the flag used to live only in the app's
     * AsyncStorage, so the server-side unread filter never saw it. Written
     * on every sibling row (session/LID twins) like mutes; cleared for the
     * caller when they open the chat (messages fetch).
     */
    public function markConversationUnread(Request $request, int $id)
    {
        $request->validate(['unread' => 'required|boolean']);
        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();

        $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('contact_jid', $conversation->contact_jid)
            ->pluck('id');

        $now = now();
        if ($request->boolean('unread')) {
            foreach ($sibIds as $cid) {
                \DB::table('crm_conversation_unread_marks')->updateOrInsert(
                    ['conversation_id' => $cid, 'user_id' => $user->id],
                    ['created_at' => $now, 'updated_at' => $now]
                );
            }
        } else {
            \DB::table('crm_conversation_unread_marks')
                ->whereIn('conversation_id', $sibIds)
                ->where('user_id', $user->id)
                ->delete();
        }

        return response()->json(['success' => true, 'marked_unread' => $request->boolean('unread')]);
    }

    /**
     * Bulk unread-mark upload — additive only, same semantics as
     * syncConversationMutes: pre-server local marks and marks made offline
     * reach the unread filter. Each mark lands on every twin row sharing
     * the contact_jid.
     */
    public function syncUnreadMarks(Request $request)
    {
        $request->validate([
            'conversation_ids' => 'present|array|max:1000',
            'conversation_ids.*' => 'integer',
        ]);

        $user = $request->user();
        $allowed = $this->getAllowedSessionIds();
        $now = now();
        $synced = 0;

        foreach ((array) $request->input('conversation_ids', []) as $cid) {
            $conv = WhatsAppConversation::whereIn('session_id', $allowed)->find((int) $cid);
            if (!$conv) continue;
            $sibIds = WhatsAppConversation::whereIn('session_id', $allowed)
                ->where('contact_jid', $conv->contact_jid)
                ->pluck('id');
            foreach ($sibIds as $sid) {
                \DB::table('crm_conversation_unread_marks')->updateOrInsert(
                    ['conversation_id' => $sid, 'user_id' => $user->id],
                    ['created_at' => $now, 'updated_at' => $now]
                );
                $synced++;
            }
        }

        return response()->json(['success' => true, 'synced' => $synced]);
    }

    /**
     * Assign a conversation to an agent. Owners may assign anyone (or null to
     * release back to the pool); agents may only claim for themselves.
     */
    public function assignConversation(Request $request, $id)
    {
        $request->validate(['agent_id' => 'nullable|integer']);

        $user = $request->user();
        $owner = $this->resolveOwner();

        if ($user->crm_role === 'agent') {
            // Agents can only claim an unassigned chat for themselves.
            $targetId = $request->filled('agent_id') ? (int) $request->agent_id : $user->id;
            if ($targetId !== $user->id) {
                return response()->json(['success' => false, 'message' => 'غير مسموح'], 403);
            }
            $conversation = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
                ->where('id', $id)
                ->firstOrFail();
            if ($err = $this->attemptClaim($conversation, $user)) {
                return $this->claimErrorResponse($err);
            }
            $this->audit('conversation.claim', ['via' => 'assign'], $conversation->id, $conversation->session_id);
            return response()->json([
                'success' => true,
                'conversation' => $conversation->fresh([
                    'assignedAgent:id,name', 'resolvedBy:id,name', 'transferredBy:id,name',
                ]),
            ]);
        }

        // Owner: target must be themselves or one of their agents.
        $targetId = $request->filled('agent_id') ? (int) $request->agent_id : null;
        if ($targetId
            && $targetId !== $owner->id
            && !User::where('id', $targetId)->where('crm_parent_id', $owner->id)->exists()) {
            return response()->json(['success' => false, 'message' => 'الموظف غير تابع لك'], 403);
        }

        $conversation = WhatsAppConversation::whereIn('session_id', $this->getAllowedSessionIds())
            ->where('id', $id)
            ->firstOrFail();

        $updates = [
            'assigned_agent_id' => $targetId,
            'assigned_at' => $targetId ? now() : null,
        ];
        if ($targetId) {
            // Assigning a handled chat reopens the workflow for the holder.
            $updates['resolved_at'] = null;
            $updates['resolved_by'] = null;
            if ($conversation->assigned_agent_id !== $targetId) {
                $updates['transferred_by'] = $user->id;
                $updates['transferred_at'] = now();
                $updates['transfer_count'] = ($conversation->transfer_count ?? 0) + 1;
                $updates['last_message_at'] = now(); // top of receiver's queue
            }
        }
        $conversation->forceFill($updates)->save();

        $this->audit('conversation.assign', ['agent_id' => $targetId], $conversation->id, $conversation->session_id);
        $this->broadcastConversation($conversation);
        if ($targetId && $targetId !== $user->id) {
            $this->broadcastTransfer($conversation, $user, User::find($targetId) ?? $owner);
        }

        return response()->json([
            'success' => true,
            'conversation' => $conversation->fresh([
                'assignedAgent:id,name', 'resolvedBy:id,name', 'transferredBy:id,name',
            ]),
        ]);
    }

    /**
     * Media, links & docs shared inside a conversation — feeds the
     * contact-info side panel like WhatsApp Web's "Contact info".
     */
    public function getConversationMedia(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds();
        $conversation = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', $id)
            ->firstOrFail();
        if (CrmConversationPrivacy::isClearedInactive($conversation)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }
        if ($locker = $this->conversationLocker($conversation, $request->user())) {
            return $this->lockedResponse($locker);
        }

        $kind = (string) $request->input('kind', 'media');
        if ($kind === 'links') {
            // URL-bearing rows — file-name-only documents excluded by the
            // LIKE match naturally (no scheme present).
            $rows = WhatsAppMessage::where('conversation_id', $conversation->id)
                ->whereNull('crm_hidden_at')
                ->where(function ($w) {
                    $w->where('message', 'like', '%http://%')
                      ->orWhere('message', 'like', '%https://%')
                      ->orWhere('media_caption', 'like', '%http%');
                })
                ->orderBy('timestamp', 'desc')->orderBy('id', 'desc')
                ->limit(min(300, max(1, (int) $request->input('limit', 60))))
                ->get(['id', 'message_id', 'message_type', 'message', 'media_caption', 'direction', 'timestamp', 'created_at']);

            return response()->json(['success' => true, 'media' => $rows]);
        }

        $rows = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->whereNull('crm_hidden_at')
            ->whereIn('message_type', ['image', 'video', 'document', 'audio', 'voice', 'sticker'])
            ->orderBy('timestamp', 'desc')->orderBy('id', 'desc')
            ->limit(min(300, max(1, (int) $request->input('limit', 30))))
            ->get(['id', 'message_id', 'message_type', 'message', 'media_url', 'media_mime_type', 'media_size', 'media_meta', 'direction', 'timestamp', 'created_at']);

        return response()->json([
            'success' => true,
            'media' => $rows,
        ]);
    }

    /**
     * Stream a message's media. <img>/<audio> tags cannot send Authorization
     * headers, so the sanctum token arrives as ?token= and is validated here.
     * History-synced media is decrypted lazily through the engine on first
     * request, then cached on disk.
     */
    /**
     * Serve a locally-stored conversation avatar — the file never expires,
     * unlike the signed pps.whatsapp.net URL it was downloaded from.
     */
    public function streamAvatar(Request $request, $id)
    {
        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken((string) $request->query('token'));
        $user = $accessToken?->tokenable;
        if (!$user instanceof User) {
            return response()->json(['success' => false, 'message' => 'Unauthenticated.'], 401);
        }
        $conversation = WhatsAppConversation::findOrFail($id);
        if ($conversation->session_id
            && $user->crm_role !== 'admin'
            && !in_array($conversation->session_id, $this->getAllowedSessionIds($user))) {
            return response()->json(['success' => false, 'message' => 'Forbidden'], 403);
        }
        $file = storage_path("app/avatars/{$conversation->id}.jpg");
        $wantsDownload = $request->boolean('download');

        // Per-user «تميّز بصورة» — the picked image replaces the contact's
        // real avatar for this user only; matched by contact_jid so every
        // session/LID twin row serves the same file. Byte-identical serving
        // to a normal avatar — no marker anywhere.
        $customPath = \DB::table('crm_conversation_custom_avatars as ca')
            ->join('whatsapp_conversations as cac', 'cac.id', '=', 'ca.conversation_id')
            ->where('ca.user_id', $user->id)
            ->where('cac.contact_jid', $conversation->contact_jid)
            ->value('ca.image_path');
        if ($customPath) {
            $customFile = storage_path('app/' . ltrim($customPath, '/'));
            if (is_file($customFile)) {
                $customMime = mime_content_type($customFile) ?: 'image/jpeg';
                if ($wantsDownload) {
                    return response()->download($customFile, "avatar_{$conversation->id}.jpg", [
                        'Content-Type' => $customMime,
                    ]);
                }
                return response()->file($customFile, [
                    'Content-Type' => $customMime,
                    'Cache-Control' => 'private, max-age=86400',
                ]);
            }
        }

        if (is_file($file)) {
            if ($wantsDownload) {
                return response()->download($file, "avatar_{$conversation->id}.jpg", [
                    'Content-Type' => 'image/jpeg',
                ]);
            }
            return response()->file($file, [
                'Content-Type' => 'image/jpeg',
                'Cache-Control' => 'private, max-age=86400',
            ]);
        }
        // Signed CDN links carry an `oe` expiry — past it they are guaranteed
        // to 403, so heal through the engine (throttled per conversation) and
        // serve the fresh local copy instead of a dead redirect.
        $expired = $conversation->contact_avatar
            && preg_match('/oe=([0-9A-Fa-f]+)/', $conversation->contact_avatar, $m)
            && hexdec($m[1]) <= time();
        $noUrl = !$conversation->contact_avatar
            || !str_starts_with($conversation->contact_avatar, 'http');

        if (($expired || $noUrl) && $conversation->contact_jid
            && Cache::add("avatar_heal:{$conversation->id}", 1, $expired ? 600 : 3600)) {
            $local = app(\App\Services\WhatsAppLidResolver::class)
                ->refreshConversationAvatar($conversation);
            if ($local && is_file($file)) {
                if ($wantsDownload) {
                    return response()->download($file, "avatar_{$conversation->id}.jpg", [
                        'Content-Type' => 'image/jpeg',
                    ]);
                }
                return response()->file($file, [
                    'Content-Type' => 'image/jpeg',
                    'Cache-Control' => 'private, max-age=86400',
                ]);
            }
            if ($expired) {
                // The dead link is known-bad — don't send the client to it.
                return response()->json(['success' => false, 'message' => 'No avatar'], 404);
            }
        } elseif ($expired) {
            return response()->json(['success' => false, 'message' => 'No avatar'], 404);
        }

        // No local copy — fall back to whatever remote URL is stored.
        if ($conversation->contact_avatar && str_starts_with($conversation->contact_avatar, 'http')) {
            if ($wantsDownload) {
                try {
                    $remote = \Illuminate\Support\Facades\Http::timeout(12)->get($conversation->contact_avatar);
                    if ($remote->successful() && strlen($remote->body()) > 0) {
                        return response($remote->body(), 200, [
                            'Content-Type' => $remote->header('Content-Type') ?: 'image/jpeg',
                            'Content-Disposition' => "attachment; filename=\"avatar_{$conversation->id}.jpg\"",
                        ]);
                    }
                } catch (\Throwable $e) {
                }
            }
            return redirect()->away($conversation->contact_avatar);
        }
        return response()->json(['success' => false, 'message' => 'No avatar'], 404);
    }

    /**
     * Group-member avatar: the sender JID on group messages isn't a
     * conversation, so avatars resolve lazily here — fetch the profile pic
     * through any connected session once, keep a permanent local copy, and
     * serve it on every render after that.
     * GET /api/crm/sender-avatar?session_id=&jid=&token=
     */
    public function streamSenderAvatar(Request $request)
    {
        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken((string) $request->query('token'));
        $user = $accessToken?->tokenable;
        if (!$user instanceof User) {
            return response()->json(['success' => false, 'message' => 'Unauthenticated.'], 401);
        }
        $sessionId = (int) $request->query('session_id');
        $jid = trim((string) $request->query('jid'));
        if (!$sessionId || !$jid) {
            return response()->json(['success' => false, 'message' => 'Missing params'], 422);
        }
        $allowed = $this->getAllowedSessionIds($user);
        if ($user->crm_role !== 'admin' && !in_array($sessionId, $allowed)) {
            return response()->json(['success' => false, 'message' => 'Forbidden'], 403);
        }

        $dir = storage_path('app/avatars/senders');
        $key = sha1($sessionId . '|' . $jid);
        $file = "{$dir}/{$key}.jpg";
        if (is_file($file)) {
            return response()->file($file, ['Content-Type' => 'image/jpeg', 'Cache-Control' => 'private, max-age=86400']);
        }
        if (Cache::has("sender_avatar_miss:{$key}")) {
            return response()->json(['success' => false, 'message' => 'No avatar'], 404);
        }

        // Strip the :N device suffix and swap @lid for its phone-number form —
        // the picture endpoint only resolves JIDs WhatsApp still tracks.
        $normJid = preg_replace('/:\d+@/', '@', $jid);
        if (!str_contains($normJid, '@')) {
            // Bare digits travel as `from` in the DB — 15+ digit ids are LIDs,
            // shorter ones are real phone numbers.
            $normJid = strlen(preg_replace('/\D/', '', $normJid)) >= 15
                ? $normJid . '@lid'
                : $normJid . '@s.whatsapp.net';
        }
        $candidates = [$normJid];
        if (str_ends_with($normJid, '@lid')) {
            $pn = DB::table('whatsapp_lid_mappings')->where('lid', $normJid)->value('pn');
            if ($pn && str_ends_with($pn, '@s.whatsapp.net')) {
                array_unshift($candidates, $pn);
            }
        }

        $picUrl = null;
        $connected = WhatsAppSession::where('status', 'connected')
            ->when($user->crm_role !== 'admin', fn ($q) => $q->whereIn('id', $allowed))
            ->get();
        foreach ($connected as $sess) {
            $token = $sess->session_token ?: (string) $sess->id;
            try {
                $res = $this->engineClient()->timeout(12)->post("{$this->engineUrl}/internal/picture/resolve", [
                    'sessionId' => $token,
                    'jids' => $candidates,
                ]);
                $pictures = $res->ok() ? ($res->json('pictures') ?: []) : [];
                foreach ($candidates as $c) {
                    if (!empty($pictures[$c])) { $picUrl = $pictures[$c]; break; }
                }
            } catch (\Throwable $e) { continue; }
            if ($picUrl) break;
        }

        if ($picUrl && str_starts_with($picUrl, 'http')) {
            try {
                $dl = \Illuminate\Support\Facades\Http::timeout(15)->get($picUrl);
                if ($dl->successful() && strlen($dl->body()) > 200) {
                    if (!is_dir($dir)) mkdir($dir, 0755, true);
                    file_put_contents($file, $dl->body());
                    return response()->file($file, ['Content-Type' => 'image/jpeg', 'Cache-Control' => 'private, max-age=86400']);
                }
            } catch (\Throwable $e) {}
        }

        Cache::add("sender_avatar_miss:{$key}", 1, 3600);
        return response()->json(['success' => false, 'message' => 'No avatar'], 404);
    }

    /**
     * Video poster frame — WhatsApp shows the clip's first frame in the
     * bubble; our stored blobs have none, so ffmpeg extracts frame 1 lazily
     * and the jpg is cached forever next to other thumbs.
     * GET /api/crm/video-thumb/{messageId}?token=
     */
    public function streamVideoThumb(Request $request, $id)
    {
        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken((string) $request->query('token'));
        $user = $accessToken?->tokenable;
        if (!$user instanceof User) {
            return response()->json(['success' => false, 'message' => 'Unauthenticated.'], 401);
        }
        $msg = WhatsAppMessage::findOrFail($id);
        if ($msg->crm_hidden_at) {
            return response()->json(['success' => false, 'message' => 'No media for this message'], 404);
        }
        if ($msg->session_id
            && $user->crm_role !== 'admin'
            && !in_array($msg->session_id, $this->getAllowedSessionIds($user))) {
            return response()->json(['success' => false, 'message' => 'Forbidden'], 403);
        }

        $dir = storage_path('app/thumbs');
        $file = "{$dir}/{$msg->id}.jpg";
        if (is_file($file)) {
            return response()->file($file, ['Content-Type' => 'image/jpeg', 'Cache-Control' => 'private, max-age=86400']);
        }

        // Incoming media may live in the main backend's storage (the engine
        // posts webhooks there too) or the CRM's own public storage.
        $local = null;
        $url = (string) ($msg->media_url ?? '');
        if ($url) {
            $path = ltrim(
                str_starts_with($url, 'http') ? (parse_url($url, PHP_URL_PATH) ?: '') : $url,
                '/'
            );
            $rel = preg_replace('#^storage/#', '', $path);
            foreach ([
                public_path($path),
                storage_path('app/public/' . $rel),
                "/var/www/Wavixa/backend/public/{$path}",
                "/var/www/Wavixa/backend/storage/app/public/{$rel}",
            ] as $candidate) {
                if (is_file($candidate)) { $local = $candidate; break; }
            }
        }
        if (!$local) {
            return response()->json(['success' => false, 'message' => 'No media'], 404);
        }

        if (!is_dir($dir)) mkdir($dir, 0755, true);
        $cmd = sprintf(
            'ffmpeg -y -loglevel error -ss 0.5 -i %s -frames:v 1 -vf "scale=480:-2" -q:v 4 %s 2>&1',
            escapeshellarg($local),
            escapeshellarg($file)
        );
        exec($cmd, $out, $code);
        if ($code !== 0 || !is_file($file)) {
            // Corrupt/odd encodings: try frame 0 without seek.
            exec(sprintf(
                'ffmpeg -y -loglevel error -i %s -frames:v 1 -vf "scale=480:-2" -q:v 4 %s 2>&1',
                escapeshellarg($local), escapeshellarg($file)
            ), $out2, $code2);
        }
        if (!is_file($file)) {
            return response()->json(['success' => false, 'message' => 'No thumb'], 404);
        }
        return response()->file($file, ['Content-Type' => 'image/jpeg', 'Cache-Control' => 'private, max-age=86400']);
    }

    public function streamMedia(Request $request, $id)
    {
        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken((string) $request->query('token'));
        $user = $accessToken?->tokenable;
        if (!$user instanceof User) {
            return response()->json(['success' => false, 'message' => 'Unauthenticated.'], 401);
        }

        $message = WhatsAppMessage::findOrFail($id);
        if ($message->crm_hidden_at) {
            return response()->json(['success' => false, 'message' => 'No media for this message'], 404);
        }

        if ($message->session_id
            && $user->crm_role !== 'admin'
            && !in_array($message->session_id, $this->getAllowedSessionIds($user))) {
            return response()->json(['success' => false, 'message' => 'Forbidden'], 403);
        }

        $base = rtrim(config('app.url'), '/');

        if ($message->media_url) {
            if ($request->boolean('download') && !str_starts_with($message->media_url, 'http')) {
                $localMedia = public_path(ltrim($message->media_url, '/'));
                if (is_file($localMedia)) {
                    $dlName = $message->media_meta['fileName'] ?? basename($localMedia);
                    return response()->download($localMedia, $dlName);
                }
            }
            $url = str_starts_with($message->media_url, 'http')
                ? $message->media_url
                : $base . $message->media_url;
            return redirect()->to($url);
        }

        $meta = $message->media_meta;
        if (!is_array($meta) || empty($meta['mediaKey'])) {
            return response()->json(['success' => false, 'message' => 'No media for this message'], 404);
        }

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/media/download", [
                'mediaKey' => $meta['mediaKey'],
                'directPath' => $meta['directPath'] ?? null,
                'url' => $meta['url'] ?? null,
                'type' => $meta['type'] ?? 'document',
                'mimetype' => $meta['mimetype'] ?? null,
            ]);

            $mediaUrl = $res->json('mediaUrl');
            if (!$mediaUrl) {
                return response()->json(['success' => false, 'message' => 'Media unavailable'], 404);
            }

            $message->update(['media_url' => $mediaUrl]);

            return redirect()->to($base . $mediaUrl);
        } catch (\Throwable $e) {
            Log::warning("CRM streamMedia engine error for message {$id}: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Media download failed'], 502);
        }
    }

    /**
     * Resolve a message's WhatsApp CDN media into local storage through the
     * engine — the same lazy decrypt streamMedia does. Patches media_url on
     * the row and returns the stored path; null when the meta is absent or
     * the CDN copy is gone.
     */
    private function resolveLazyMediaUrl(WhatsAppMessage $message): ?string
    {
        $meta = $message->media_meta;
        if (!is_array($meta) || empty($meta['mediaKey'])) {
            return null;
        }
        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/media/download", [
                'mediaKey' => $meta['mediaKey'],
                'directPath' => $meta['directPath'] ?? null,
                'url' => $meta['url'] ?? null,
                'type' => $meta['type'] ?? 'document',
                'mimetype' => $meta['mimetype'] ?? null,
            ]);
            $mediaUrl = $res->json('mediaUrl');
            if ($mediaUrl) {
                $message->update(['media_url' => $mediaUrl]);
                return $mediaUrl;
            }
        } catch (\Throwable $e) {
            Log::info("CRM lazy media resolve failed for message {$message->id}: " . $e->getMessage());
        }
        return null;
    }

    /**
     * WhatsApp statuses (stories) — grouped exactly like the WA Status tab:
     * my own items, recent (unviewed) contacts, then viewed contacts. Rows
     * survive deletion (deleted_at only flags them) and the 24h expiry is
     * enforced by the window here, not by dropping data.
     */
    public function getStatuses(Request $request)
    {
        $allowed = $this->getAllowedSessionIds();
        // 30-hour display window — owner asked for آخر ٣٠ ساعة فقط (WhatsApp
        // runs 24h; we keep a slightly wider net). Rows older than the window
        // stay in the table untouched — they're just not listed. Deleted
        // stories inside the window keep their row (deleted_at) and stay
        // visible with the "محذوفة" marker, like the anti-delete bubble.
        $window = now()->subHours(30);
        $liveCutoff = $window;

        // Per-poster aggregates — group headers only, no row hydration.
        $agg = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('is_mine', false)
            ->where('posted_at', '>=', $window)
            ->selectRaw("poster_phone, count(*) as c,
                sum(deleted_at is not null) as del_count,
                sum(viewed_at is null and deleted_at is null) as unseen_count,
                sum(viewed_at is null and deleted_at is null and posted_at >= ?) as live_unseen", [$liveCutoff])
            ->groupBy('poster_phone')
            ->get()
            ->keyBy('poster_phone');

        // Latest status per poster (MySQL 8 window) — name/avatar/time shown
        // on each ring come from their newest story inside the window, plus
        // a light thumb payload so the ring can preview that newest story.
        $latest = collect(\DB::select(
            "select poster_phone, poster_name, poster_avatar, posted_at,
                id, type, body, media_url, media_mime_type, lazy_media_key from (
                select id, poster_phone, poster_name, poster_avatar, posted_at,
                    type, body, media_url, media_mime_type,
                    media_meta->>'$.mediaKey' as lazy_media_key,
                    row_number() over (partition by poster_phone order by posted_at desc, id desc) rn
                from whatsapp_statuses
                where session_id in (" . implode(',', array_map('intval', $allowed)) . ")
                    and is_mine = 0 and posted_at >= '" . $window->toDateTimeString() . "'
            ) t where rn = 1"
        ))->keyBy('poster_phone');

        // Live contact resolution — the saved name/avatar may have been
        // learned after the status row was first stored.
        $phones = $agg->keys()->all();
        $contacts = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('contact_phone', $phones)
            ->get()->keyBy('contact_phone');

        // Own account digits — a mention listing them flips mentioned_me,
        // which renders the «أُشرت فيها» chip in the viewer.
        $ownPhones = WhatsAppSession::whereIn('id', $allowed)
            ->pluck('phone_number')
            ->map(fn ($p) => preg_replace('/\D/', '', (string) $p))
            ->filter()->unique()->values()->all();
        $ownLookup = array_flip($ownPhones);

        $mapItem = function ($s) use ($contacts, $ownLookup) {
            $c = $contacts->get($s->poster_phone);
            $saved = ($c && $c->contact_name && !preg_match('/^\+?\d+$/', trim($c->contact_name)))
                ? $c->contact_name : null;
            $mentions = is_array($s->mentions ?? null)
                ? $s->mentions
                : (json_decode((string) ($s->mentions ?? ''), true) ?: null);
            $mentionedMe = false;
            foreach ((array) $mentions as $mj) {
                $d = preg_replace('/\D/', '', explode('@', (string) $mj)[0]);
                if ($d !== '' && isset($ownLookup[$d])) { $mentionedMe = true; break; }
            }
            return [
                'id' => $s->id,
                'poster_phone' => $s->poster_phone,
                'poster_name' => $saved ?: ($s->poster_name ?: '+' . $s->poster_phone),
                'poster_avatar' => $c?->contact_avatar ?: $s->poster_avatar,
                'is_mine' => (bool) $s->is_mine,
                'type' => $s->type,
                'body' => $s->body,
                'media_url' => $s->media_url,
                'media_mime_type' => $s->media_mime_type,
                'has_lazy_media' => !$s->media_url && !empty($s->lazy_media_key),
                'posted_at' => $s->posted_at ? \Carbon\Carbon::parse($s->posted_at)->toIso8601String() : null,
                'expires_at' => $s->expires_at ? \Carbon\Carbon::parse($s->expires_at)->toIso8601String() : null,
                'deleted_at' => $s->deleted_at ? \Carbon\Carbon::parse($s->deleted_at)->toIso8601String() : null,
                'viewed_at' => $s->viewed_at ? \Carbon\Carbon::parse($s->viewed_at)->toIso8601String() : null,
                'my_reaction' => $s->my_reaction ?? null,
                'mentions' => $mentions,
                'mentioned_me' => $mentionedMe,
            ];
        };

        // Own stories — newest first, same 30h window; a 61st row flags the
        // lazy tail.
        $mineRows = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('is_mine', true)
            ->where('posted_at', '>=', $window)
            ->orderBy('posted_at', 'desc')->orderBy('id', 'desc')
            ->limit(61)
            ->get([
                'id', 'session_id', 'poster_phone', 'poster_name', 'poster_avatar',
                'is_mine', 'type', 'body', 'media_url', 'media_mime_type',
                'posted_at', 'expires_at', 'deleted_at', 'viewed_at', 'my_reaction', 'mentions',
                \DB::raw("media_meta->>'$.mediaKey' as lazy_media_key"),
            ]);
        $mine = $mineRows->take(60)->map($mapItem)->values();

        // Embed items only for posters with live unseen stories — capped at
        // 60 newest per poster in SQL so a prolific poster can't hydrate
        // thousands of rows for nothing.
        $livePosters = $agg->filter(fn ($a) => $a->live_unseen > 0)->keys()->all();
        $liveItems = collect();
        if (count($livePosters)) {
            $inPhones = "'" . implode("','", array_map('addslashes', $livePosters)) . "'";
            $inSess = implode(',', array_map('intval', $allowed));
            $liveItems = collect(\DB::select(
                "select * from (
                    select s.id, s.session_id, s.poster_phone, s.poster_name, s.poster_avatar,
                        s.is_mine, s.type, s.body, s.media_url, s.media_mime_type,
                        s.posted_at, s.expires_at, s.deleted_at, s.viewed_at, s.my_reaction, s.mentions,
                        s.media_meta->>'$.mediaKey' as lazy_media_key,
                        row_number() over (
                            partition by poster_phone order by posted_at desc, id desc
                        ) rn
                    from whatsapp_statuses s
                    where s.session_id in ({$inSess}) and s.is_mine = 0
                        and s.poster_phone in ({$inPhones})
                        and s.posted_at >= '" . $window->toDateTimeString() . "'
                ) t where rn <= 60"
            ))->map($mapItem)->groupBy('poster_phone');
        }

        // Posters this user muted — they drop out of Recent/Viewed into the
        // collapsed "الحالات التي تم كتمها" section (WhatsApp's silent mute).
        $mutedPhones = array_flip(\App\Models\WhatsAppStatusMute::where('user_id', Auth::id())
            ->pluck('poster_phone')->all());

        $recent = [];
        $viewed = [];
        $muted = [];
        foreach ($agg as $phone => $a) {
            $head = $latest->get($phone);
            $c = $contacts->get($phone);
            $saved = ($c && $c->contact_name && !preg_match('/^\+?\d+$/', trim($c->contact_name)))
                ? $c->contact_name : null;
            $isMuted = isset($mutedPhones[$phone]);
            $isRecent = $a->live_unseen > 0 && !$isMuted;
            // Muted rings with unseen stories still embed items — their ring
            // segments and thumbnails need the same per-item state Recent has.
            $embedded = $a->live_unseen > 0 ? ($liveItems->get($phone) ?: collect())->take(60)->values() : [];
            $g = [
                'poster_phone' => $phone,
                'poster_name' => $saved ?: ($head->poster_name ?? '+' . $phone),
                'poster_avatar' => $c?->contact_avatar ?: ($head->poster_avatar ?? null),
                'count' => (int) $a->c,
                'unseen_count' => (int) $a->unseen_count,
                'has_deleted' => $a->del_count > 0,
                'latest_at' => $head?->posted_at ? \Carbon\Carbon::parse($head->posted_at)->toIso8601String() : null,
                // Newest story's media/text so the list ring can show a real
                // thumbnail even where items stay lazily un-hydrated.
                'thumb' => $head ? [
                    'id' => (int) $head->id,
                    'type' => $head->type,
                    'body' => $head->body,
                    'media_url' => $head->media_url,
                    'media_mime_type' => $head->media_mime_type,
                    'has_lazy_media' => !$head->media_url && !empty($head->lazy_media_key),
                ] : null,
                'items' => $embedded,
                'has_more' => $a->c > count($embedded),
            ];
            if ($isMuted) {
                $muted[] = $g;
            } elseif ($isRecent) {
                $recent[] = $g;
            } else {
                $viewed[] = $g;
            }
        }
        $byLatest = fn ($a, $b) => strtotime($b['latest_at']) <=> strtotime($a['latest_at']);
        usort($recent, $byLatest);
        usort($viewed, $byLatest);
        usort($muted, $byLatest);

        // Echo the posting session's privacy so the composer preselects it.
        $privacy = null;
        $postSession = WhatsAppSession::whereIn('id', $allowed)
            ->where('status', 'connected')->orderByDesc('last_activity_at')->first();
        if ($postSession) {
            $privacy = $postSession->status_privacy ?: ['mode' => 'contacts', 'list' => []];
        }

        return response()->json([
            'success' => true,
            'mine' => $mine,
            'mine_has_more' => $mineRows->count() > 60,
            'recent' => $recent,
            'viewed' => $viewed,
            'muted' => $muted,
            'my_privacy' => $privacy,
        ]);
    }

    /**
     * Full story list for one poster — the statuses index only embeds items
     * for live rings; archived/truncated groups load on open through here.
     * `?mine=1` returns the owner's own stories.
     */
    public function getStatusItems(Request $request)
    {
        $allowed = $this->getAllowedSessionIds();
        $q = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->orderBy('posted_at', 'desc')->orderBy('id', 'desc');
        if ($request->filled('status_id')) {
            // Deep-link from a status-reply quote card — one row, fresh state.
            // Deliberately NOT window-scoped: a quote to an expired story
            // should still open it (it renders with the محذوفة/expired state).
            $q->where('id', (int) $request->query('status_id'));
        } else {
            // List paths mirror the index's 30-hour display window.
            $q->where('posted_at', '>=', now()->subHours(30));
            if ($request->boolean('mine')) {
                $q->where('is_mine', true);
            } else {
                $phone = preg_replace('/\D/', '', (string) $request->query('poster_phone', ''));
                if ($phone === '') {
                    return response()->json(['success' => false, 'message' => 'poster_phone required'], 422);
                }
                $q->where('poster_phone', $phone);
            }
        }
        $rows = $q->get([
            'id', 'session_id', 'poster_phone', 'poster_name', 'poster_avatar',
            'is_mine', 'type', 'body', 'media_url', 'media_mime_type',
            'posted_at', 'expires_at', 'deleted_at', 'viewed_at', 'my_reaction', 'mentions',
            \DB::raw("media_meta->>'$.mediaKey' as lazy_media_key"),
        ]);

        $posterPhone = $rows->first()?->poster_phone;
        $contact = $posterPhone
            ? WhatsAppConversation::whereIn('session_id', $allowed)
                ->where('contact_phone', $posterPhone)->first()
            : null;
        $saved = ($contact && $contact->contact_name && !preg_match('/^\+?\d+$/', trim($contact->contact_name)))
            ? $contact->contact_name : null;
        $ownLookup = array_flip(WhatsAppSession::whereIn('id', $allowed)
            ->pluck('phone_number')
            ->map(fn ($p) => preg_replace('/\D/', '', (string) $p))
            ->filter()->unique()->values()->all());

        $items = $rows->map(function ($s) use ($saved, $contact, $ownLookup) {
            $mentions = is_array($s->mentions) ? $s->mentions : null;
            $mentionedMe = false;
            foreach ((array) $mentions as $mj) {
                $d = preg_replace('/\D/', '', explode('@', (string) $mj)[0]);
                if ($d !== '' && isset($ownLookup[$d])) { $mentionedMe = true; break; }
            }
            return [
            'id' => $s->id,
            'poster_phone' => $s->poster_phone,
            'poster_name' => $saved ?: ($s->poster_name ?: '+' . $s->poster_phone),
            'poster_avatar' => $contact?->contact_avatar ?: $s->poster_avatar,
            'is_mine' => (bool) $s->is_mine,
            'type' => $s->type,
            'body' => $s->body,
            'media_url' => $s->media_url,
            'media_mime_type' => $s->media_mime_type,
            'has_lazy_media' => !$s->media_url && !empty($s->lazy_media_key),
            'posted_at' => $s->posted_at ? \Carbon\Carbon::parse($s->posted_at)->toIso8601String() : null,
            'expires_at' => $s->expires_at ? \Carbon\Carbon::parse($s->expires_at)->toIso8601String() : null,
            'deleted_at' => $s->deleted_at ? \Carbon\Carbon::parse($s->deleted_at)->toIso8601String() : null,
            'viewed_at' => $s->viewed_at ? \Carbon\Carbon::parse($s->viewed_at)->toIso8601String() : null,
            'my_reaction' => $s->my_reaction ?? null,
            'mentions' => $mentions,
            'mentioned_me' => $mentionedMe,
            ];
        })->values();

        return response()->json(['success' => true, 'items' => $items]);
    }

    /**
     * Mark a status item as seen — drives the Recent/Viewed split exactly
     * like WhatsApp moves a contact down once you watched their story.
     */
    public function viewStatus(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds();
        $status = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('id', $id)->firstOrFail();
        if (!$status->viewed_at) {
            $status->update(['viewed_at' => now()]);

            // Real read receipt — the poster's WhatsApp lists us in their
            // "شوهدت من" exactly like watching the story on a phone. Sent as
            // <receipt to=status@broadcast participant=<poster> type=read>;
            // deferred past the response so it never blocks the UI.
            if (!$status->is_mine && $status->message_id) {
                $session = WhatsAppSession::find($status->session_id);
                $token = $session?->session_token;
                if ($token && $status->poster_jid) {
                    $engineUrl = $this->engineUrl;
                    $apiKey = $this->apiKey;
                    $mid = $status->message_id;
                    $poster = $status->poster_jid;
                    defer(function () use ($engineUrl, $apiKey, $token, $mid, $poster) {
                        try {
                            Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                                ->timeout(15)
                                ->post("{$engineUrl}/internal/messages/read", [
                                    'sessionId' => $token,
                                    'chatJid' => 'status@broadcast',
                                    'messageIds' => [$mid],
                                    'participant' => $poster,
                                ]);
                        } catch (\Throwable $e) {
                            Log::debug("CRM status view receipt failed for {$mid}: " . $e->getMessage());
                        }
                    });
                }
            }
        }
        return response()->json(['success' => true]);
    }

    /**
     * Stream a status's media — same ?token= auth + lazy engine decrypt as
     * streamMedia, but against whatsapp_statuses.
     */
    public function streamStatusMedia(Request $request, $id)
    {
        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken((string) $request->query('token'));
        $user = $accessToken?->tokenable;
        if (!$user instanceof User) {
            return response()->json(['success' => false, 'message' => 'Unauthenticated.'], 401);
        }

        $status = \App\Models\WhatsAppStatus::findOrFail($id);
        if ($status->session_id
            && $user->crm_role !== 'admin'
            && !in_array($status->session_id, $this->getAllowedSessionIds($user))) {
            return response()->json(['success' => false, 'message' => 'Forbidden'], 403);
        }

        $base = rtrim(config('app.url'), '/');

        if ($status->media_url) {
            $url = str_starts_with($status->media_url, 'http')
                ? $status->media_url
                : $base . $status->media_url;
            return redirect()->to($url);
        }

        $meta = $status->media_meta;
        if (!is_array($meta) || empty($meta['mediaKey'])) {
            return response()->json(['success' => false, 'message' => 'No media for this status'], 404);
        }

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/media/download", [
                'mediaKey' => $meta['mediaKey'],
                'directPath' => $meta['directPath'] ?? null,
                'url' => $meta['url'] ?? null,
                'type' => $meta['type'] ?? 'document',
                'mimetype' => $meta['mimetype'] ?? null,
            ]);
            $mediaUrl = $res->json('mediaUrl');
            if (!$mediaUrl) {
                return response()->json(['success' => false, 'message' => 'Media unavailable'], 404);
            }
            $status->update(['media_url' => $mediaUrl]);
            return redirect()->to($base . $mediaUrl);
        } catch (\Throwable $e) {
            Log::warning("CRM streamStatusMedia engine error for status {$id}: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Media download failed'], 502);
        }
    }

    // ---- WhatsApp status parity: post / delete / viewers / reply / react / mute ----

    /**
     * Session a status posts from — the requested one (must be allowed) or
     * the caller's first live session.
     */
    private function pickStatusSession(Request $request, array $allowed): ?WhatsAppSession
    {
        $q = WhatsAppSession::whereIn('id', $allowed);
        if ($request->filled('session_id')) {
            $q->where('id', (int) $request->input('session_id'));
        }
        $session = $q->where('status', 'connected')
            ->orderByDesc('last_activity_at')->first()
            ?: $q->orderByDesc('last_activity_at')->first();
        return ($session && $this->sessionIsLive($session)) ? $session : null;
    }

    /**
     * Normalize a status-privacy payload to {mode,list} — WhatsApp's three
     * audience modes: contacts / contacts-except / only-share-with.
     */
    private function normalizeStatusPrivacy($raw): array
    {
        $mode = is_array($raw) ? ($raw['mode'] ?? 'contacts') : 'contacts';
        if (!in_array($mode, ['contacts', 'except', 'only'], true)) {
            $mode = 'contacts';
        }
        $list = [];
        foreach ((array) ($raw['list'] ?? []) as $p) {
            $d = preg_replace('/\D/', '', (string) $p);
            if ($d !== '') $list[] = $d;
        }
        return ['mode' => $mode, 'list' => array_values(array_unique($list))];
    }

    /**
     * Build statusJidList — the audience account jids for a status post.
     * Every 1:1 contact (groups/newsletters can't be an audience), filtered
     * by the session's status privacy. LID contacts pass through as @lid;
     * everyone else goes as PN digits and the engine maps canonical forms.
     */
    private function statusAudienceJids(WhatsAppSession $session, array $privacy): array
    {
        $rows = WhatsAppConversation::where('user_id', $session->user_id)
            ->get(['contact_jid', 'contact_phone']);
        $jids = [];
        foreach ($rows as $c) {
            $jid = (string) $c->contact_jid;
            if (str_ends_with($jid, '@g.us') || str_ends_with($jid, '@newsletter')
                || $jid === 'status@broadcast' || $jid === '') {
                continue;
            }
            if (str_ends_with($jid, '@lid')) {
                $jids[] = $jid;
                continue;
            }
            $digits = preg_replace('/\D/', '', (string) ($c->contact_phone ?: explode('@', $jid)[0]));
            if ($digits !== '') {
                $jids[] = $digits . '@s.whatsapp.net';
            }
        }
        $jids = array_values(array_unique($jids));
        $list = array_flip((array) ($privacy['list'] ?? []));
        $mode = $privacy['mode'] ?? 'contacts';
        if ($mode === 'contacts') {
            return $jids;
        }
        return array_values(array_filter($jids, function ($j) use ($mode, $list) {
            $digits = preg_replace('/\D/', '', explode('@', $j)[0]);
            return $mode === 'only' ? isset($list[$digits]) : !isset($list[$digits]);
        }));
    }

    /** Shared-source rows are server-generated paths only, but keep the
     *  deletion guard narrow anyway — this code handles large user media. */
    private function deleteStatusSourceUpload(object $row): void
    {
        $base = rtrim(public_path('storage/crm_media'), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
        $path = (string) ($row->path ?? '');
        if ($path !== '' && str_starts_with($path, $base) && is_file($path)) {
            @unlink($path);
        }
        DB::table('crm_status_source_uploads')->where('id', $row->id)->delete();
    }

    private function purgeExpiredStatusSourceUploads(): void
    {
        $rows = DB::table('crm_status_source_uploads')
            ->where('expires_at', '<', now())
            ->orderBy('id')
            ->limit(20)
            ->get();
        foreach ($rows as $row) {
            $this->deleteStatusSourceUpload($row);
        }
    }

    private function findStatusSourceUpload(int $userId, string $token): ?object
    {
        if ($token === '') return null;
        $row = DB::table('crm_status_source_uploads')
            ->where('user_id', $userId)
            ->where('token', $token)
            ->where('expires_at', '>=', now())
            ->first();
        // A row whose file was externally cleaned is not a usable master.
        // Drop it so a retry carrying bytes can re-create the token instead
        // of insertOrIgnore being blocked by the dead row forever.
        if ($row && !is_file((string) $row->path)) {
            DB::table('crm_status_source_uploads')->where('id', $row->id)->delete();
            return null;
        }
        return $row;
    }

    /**
     * Post a status update — text/photo/video/voice, exactly like WhatsApp's
     * composer. Uploads to crm_media, fans out through the engine's status
     * broadcast, and stores our own is_mine row immediately (WhatsApp does
     * not echo your own status stanza back to the sender).
     */
    public function postStatus(Request $request)
    {
        $request->validate([
            'type' => 'required|string|in:text,image,video,voice',
            'text' => 'nullable|string|max:2000',
            'background_color' => 'nullable|string|max:20',
            'font' => 'nullable|integer|min:0|max:10',
            'caption' => 'nullable|string|max:2000',
            'session_id' => 'nullable|integer',
            'privacy' => 'nullable|array',
            'privacy.mode' => 'nullable|string|in:contacts,except,only',
            'privacy.list' => 'nullable|array|max:2000',
            // 100MB — matches nginx client_max_body_size + fpm limits; a 30s
            // HD clip segment from a phone camera can clear the old 50MB.
            'file' => 'nullable|file|max:102400',
            'edit_spec' => 'nullable|string|max:200000',
            'mentions' => 'nullable|array|max:5',
            'mentions.*' => 'string|max:60',
            'post_ref' => 'nullable|string|max:64',
            // Multi-segment stories share one uploaded master. The token is
            // client-generated but only ever used as a random lookup key; the
            // stored file name itself is server-generated.
            'source_upload_token' => 'nullable|string|min:8|max:80|regex:/^[A-Za-z0-9_-]+$/',
            'source_preserve' => 'nullable|boolean',
            'source_final' => 'nullable|boolean',
        ]);

        $allowed = $this->getAllowedSessionIds();
        $session = $this->pickStatusSession($request, $allowed);
        if (!$session) {
            return response()->json(['success' => false, 'message' => 'لا يوجد جهاز واتساب متصل حالياً'], 400);
        }

        // Idempotent retry: the mobile outbox reuses one post_ref across
        // every attempt of the same story. If an earlier attempt reached the
        // engine but the response died in flight (the old 60s fastcgi window
        // or a client timeout), the retry returns the created row instead of
        // fanning out a duplicate story — same cref_* semantics as chat.
        $postRef = trim((string) $request->input('post_ref', ''));
        $sourceToken = trim((string) $request->input('source_upload_token', ''));
        $sourceRow = null;
        if ($sourceToken !== '') {
            $this->purgeExpiredStatusSourceUploads();
            $sourceRow = $this->findStatusSourceUpload((int) $session->user_id, $sourceToken);
        }
        if ($postRef !== '') {
            $dupe = \App\Models\WhatsAppStatus::where('user_id', $session->user_id)
                ->where('post_ref', $postRef)
                ->where('created_at', '>=', now()->subHours(6))
                ->latest('id')
                ->first();
            if ($dupe) {
                $response = ['success' => true, 'status' => $dupe, 'deduped' => true];
                if ($sourceRow) $response['source_upload_token'] = $sourceToken;
                return response()->json($response);
            }
        }

        $owner = $this->resolveOwner();
        try {
            $this->subscriptionService->assertCanSendMessage($owner);
        } catch (\RuntimeException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'code' => 'MESSAGE_LIMIT_REACHED',
            ], 403);
        }

        $type = (string) $request->input('type');
        $text = trim((string) $request->input('text', ''));
        $caption = trim((string) $request->input('caption', ''));
        if ($type === 'text' && $text === '') {
            return response()->json(['success' => false, 'message' => 'نص الحالة فارغ'], 422);
        }
        if ($type !== 'text' && !$request->hasFile('file')) {
            if ($sourceToken !== '' && (!$sourceRow || !is_file((string) $sourceRow->path))) {
                return response()->json([
                    'success' => false,
                    'message' => 'انتهت صلاحية الملف المرفوع — تتم إعادة الرفع',
                    'code' => 'SOURCE_UPLOAD_EXPIRED',
                ], 410);
            }
            if (!$sourceRow) {
                return response()->json(['success' => false, 'message' => 'ملف الحالة مطلوب'], 422);
            }
        }

        // Persist the privacy setting the composer picked (or reuse stored).
        $privacy = $request->filled('privacy')
            ? $this->normalizeStatusPrivacy($request->input('privacy'))
            : $this->normalizeStatusPrivacy($session->status_privacy ?: []);
        if ($request->filled('privacy')) {
            $session->update(['status_privacy' => $privacy]);
        }
        $audience = $this->statusAudienceJids($session, $privacy);
        if (!count($audience)) {
            return response()->json(['success' => false, 'message' => 'لا يوجد جمهور للحالة'], 422);
        }

        // @mentions — digit inputs resolve to canonical account jids the same
        // way the audience does (a known @lid contact stays @lid; everyone
        // else goes as PN digits). Mentioned contacts also join the audience
        // engine-side, so they always see the story they were tagged in.
        $mentionJids = [];
        foreach ((array) $request->input('mentions', []) as $m) {
            $digits = preg_replace('/\D/', '', (string) $m);
            if ($digits === '') continue;
            $conv = WhatsAppConversation::where('user_id', $session->user_id)
                ->where('contact_phone', 'like', '%' . $digits)
                ->orderByRaw('length(contact_phone) asc')
                ->first(['contact_jid']);
            $jid = (string) ($conv->contact_jid ?? '');
            $mentionJids[] =
                $jid !== '' && !str_ends_with($jid, '@g.us') && !str_ends_with($jid, '@newsletter')
                    ? $jid
                    : $digits . '@s.whatsapp.net';
        }
        $mentionJids = array_values(array_unique($mentionJids));

        $wireStatusSetting = [
            'contacts' => 'contacts',
            'except' => 'denylist',
            'only' => 'allowlist',
        ][$privacy['mode'] ?? 'contacts'] ?? 'contacts';
        $payload = [
            'sessionId' => $session->session_token ?: (string) $session->id,
            'type' => $type,
            'statusJidList' => $audience,
            'statusSetting' => $wireStatusSetting,
        ];
        if ($mentionJids) {
            $payload['mentions'] = $mentionJids;
        }
        $mediaUrl = null;
        $mimeType = null;
        $fileSize = null;

        if ($type === 'text') {
            $payload['message'] = $text;
            if ($request->filled('background_color')) {
                $payload['backgroundColor'] = (string) $request->input('background_color');
            }
            if ($request->filled('font')) {
                $payload['font'] = (int) $request->input('font');
            }
            // Link preview — WhatsApp renders an OG card under text statuses
            // carrying a URL (extendedTextMessage preview fields).
            if (preg_match('/https?:\/\/[^\s<>"\']+/i', $text, $mm)) {
                $preview = $this->fetchStatusLinkPreview($mm[0]);
                if ($preview) {
                    $payload['linkPreview'] = $preview;
                }
            }
        } else {
            $uploadedFile = $request->file('file');
            $useSharedSource = $sourceRow && is_file((string) $sourceRow->path);
            $ext = $type === 'image' ? 'jpg' : ($type === 'video' ? 'mp4' : 'ogg');

            if ($useSharedSource) {
                // Segments after the first copy the preserved master instead
                // of uploading the same large video again. The master itself
                // stays untouched until the final segment succeeds.
                $sourcePath = (string) $sourceRow->path;
                $sourceExt = strtolower((string) pathinfo($sourcePath, PATHINFO_EXTENSION));
                if ($sourceExt !== '' && preg_match('/^[a-z0-9]{2,5}$/', $sourceExt)) {
                    $ext = $sourceExt;
                }
                $mimeType = $sourceRow->mime_type ?: (mime_content_type($sourcePath) ?: null);
                $fileSize = (int) ($sourceRow->size ?: @filesize($sourcePath));
                $storedName = 'crm_' . time() . '_' . Str::random(8) . '.' . $ext;
                $localFilePath = public_path('storage/crm_media/' . $storedName);
                if (!@copy($sourcePath, $localFilePath)) {
                    return response()->json([
                        'success' => false,
                        'message' => 'تعذر تجهيز الملف المرفوع — تتم إعادة الرفع',
                        'code' => 'SOURCE_UPLOAD_EXPIRED',
                    ], 410);
                }
            } else {
                if (!$uploadedFile) {
                    return response()->json(['success' => false, 'message' => 'ملف الحالة مطلوب'], 422);
                }
                $mimeType = $uploadedFile->getMimeType();
                $fileSize = $uploadedFile->getSize();
                $ext = $uploadedFile->getClientOriginalExtension() ?: $ext;
                $storedName = 'crm_' . time() . '_' . Str::random(8) . '.' . $ext;
                $uploadedFile->move(public_path('storage/crm_media'), $storedName);
                $localFilePath = public_path('storage/crm_media/' . $storedName);
            }
            $mediaUrl = '/storage/crm_media/' . $storedName;

            // First segment of a multi-part story: preserve one pristine copy
            // of the uploaded master BEFORE trim/edit mutations. Later segments
            // reference this token and only copy/trim locally on the server.
            if ($uploadedFile && !$useSharedSource && $sourceToken !== '' && $request->boolean('source_preserve')) {
                $masterExt = preg_replace('/[^a-zA-Z0-9]/', '', (string) $ext) ?: 'mp4';
                $masterName = 'crm_src_' . Str::random(24) . '.' . strtolower($masterExt);
                $masterPath = public_path('storage/crm_media/' . $masterName);
                if (@copy($localFilePath, $masterPath)) {
                    DB::table('crm_status_source_uploads')->insertOrIgnore([
                        'user_id' => $session->user_id,
                        'token' => $sourceToken,
                        'path' => $masterPath,
                        'mime_type' => $mimeType,
                        'size' => (int) @filesize($masterPath),
                        'expires_at' => now()->addHours(12),
                        'created_at' => now(),
                        'updated_at' => now(),
                    ]);
                    $sourceRow = $this->findStatusSourceUpload((int) $session->user_id, $sourceToken);
                    if ($sourceRow && (string) $sourceRow->path !== $masterPath && is_file($masterPath)) {
                        @unlink($masterPath);
                    }
                }
            }

            $seconds = null;
            $waveformB64 = null;

            // Reshare editing — same server-side spec as chat media sends:
            // image crop/rotate/stickers and video trim are baked into the
            // stored file before it fans out as OUR status.
            if ($request->filled('edit_spec') && ($type === 'image' || $type === 'video')) {
                $editSpec = json_decode((string) $request->input('edit_spec'), true);
                if (is_array($editSpec)) {
                    $editor = app(\App\Services\CrmMediaEditService::class);
                    $srcMediaPath = $localFilePath;
                    $edited = null;
                    if ($type === 'image' && $editor->hasImageChanges($editSpec)) {
                        $edited = $editor->applyImageEdits($srcMediaPath, $editSpec, public_path('storage/crm_media'));
                    } elseif ($type === 'video' && $editor->hasVideoChanges($editSpec)) {
                        $edited = $editor->applyVideoEdits($srcMediaPath, $editSpec, public_path('storage/crm_media'));
                    }
                    if ($edited && is_file($edited['path'])) {
                        @unlink($srcMediaPath);
                        $storedName = $edited['name'];
                        $localFilePath = $edited['path'];
                        $mediaUrl = '/storage/crm_media/' . $storedName;
                        $mimeType = $edited['mime'];
                        $fileSize = (int) @filesize($localFilePath);
                        $seconds = $edited['seconds'] ?? $seconds;
                    }
                }
            }

            // Music attach — WhatsApp's status music sticker. An uploaded
            // audio track gets muxed in: image+track becomes a still-frame
            // video story, video+track replaces the original audio (the
            // track loops to cover the clip's length).
            $musicFile = $request->file('music');
            if ($musicFile && ($type === 'image' || $type === 'video')) {
                $musicPath = null;
                try {
                    $mExt = strtolower((string) ($musicFile->getClientOriginalExtension() ?: 'mp3'));
                    if (!preg_match('/^(mp3|m4a|aac|ogg|opus|wav|flac|wma|mp4)$/', $mExt)) {
                        $mExt = 'mp3';
                    }
                    $mName = 'crm_' . time() . '_' . Str::random(8) . '.' . $mExt;
                    $musicFile->move(public_path('storage/crm_media'), $mName);
                    $musicPath = public_path('storage/crm_media/' . $mName);

                    $muxName = 'crm_' . time() . '_' . Str::random(8) . '.mp4';
                    $muxPath = public_path('storage/crm_media/' . $muxName);
                    if ($type === 'image') {
                        \Illuminate\Support\Facades\Process::timeout(90)->run([
                            'ffmpeg', '-y', '-v', 'error',
                            '-loop', '1', '-framerate', '1', '-i', $localFilePath,
                            '-i', $musicPath,
                            '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage',
                            '-pix_fmt', 'yuv420p',
                            '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
                            '-c:a', 'aac', '-b:a', '128k',
                            '-t', '30', '-shortest',
                            '-movflags', '+faststart',
                            $muxPath,
                        ])->throw();
                    } else {
                        \Illuminate\Support\Facades\Process::timeout(90)->run([
                            'ffmpeg', '-y', '-v', 'error',
                            '-i', $localFilePath,
                            '-stream_loop', '-1', '-i', $musicPath,
                            '-map', '0:v:0', '-map', '1:a:0',
                            '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
                            '-shortest',
                            '-movflags', '+faststart',
                            $muxPath,
                        ])->throw();
                    }
                    if (is_file($muxPath)) {
                        @unlink($localFilePath);
                        $localFilePath = $muxPath;
                        $mediaUrl = '/storage/crm_media/' . $muxName;
                        $mimeType = 'video/mp4';
                        $fileSize = (int) @filesize($muxPath);
                        // A photo story with music plays as a video status.
                        $type = 'video';
                        $payload['type'] = 'video';
                        $probe = \Illuminate\Support\Facades\Process::run([
                            'ffprobe', '-v', 'error', '-show_entries', 'format=duration',
                            '-of', 'csv=p=0', $muxPath,
                        ]);
                        if ($probe->successful()) {
                            $seconds = max(1, (int) round((float) trim($probe->output())));
                        }
                    }
                    @unlink($musicPath);
                } catch (\Throwable $e) {
                    // Music is decorative — a mux failure posts the media
                    // clean rather than sinking the whole status.
                    Log::warning('CRM status music mux failed: ' . $e->getMessage());
                    @unlink($musicPath);
                    if (isset($muxPath) && is_file($muxPath)) {
                        @unlink($muxPath);
                    }
                }
            }

            if ($type === 'voice' && str_starts_with((string) $mimeType, 'audio/') === false
                && str_starts_with((string) $mimeType, 'video/') === false) {
                return response()->json(['success' => false, 'message' => 'ملف صوتي غير صالح'], 422);
            }
            if ($type === 'voice' || $type === 'audio') {
                // Same ogg/opus + PCM pass as chat voice notes — WhatsApp
                // rejects non-opus voice statuses.
                $oggName = 'crm_' . time() . '_' . Str::random(8) . '.ogg';
                $oggPath = public_path('storage/crm_media/' . $oggName);
                $pcmPath = sys_get_temp_dir() . '/wavixa_pcm_' . Str::random(8) . '.s16';
                try {
                    \Illuminate\Support\Facades\Process::run([
                        'ffmpeg', '-y', '-v', 'error', '-i', $localFilePath,
                        '-vn', '-c:a', 'libopus', '-b:a', '24k', '-ar', '48000', '-ac', '1', $oggPath,
                        '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', $pcmPath,
                    ])->throw();
                    if (is_file($pcmPath)) {
                        $pcmBytes = file_get_contents($pcmPath);
                        @unlink($pcmPath);
                        if (is_string($pcmBytes) && strlen($pcmBytes) >= 2) {
                            $seconds = max(1, (int) round(strlen($pcmBytes) / 2 / 8000));
                            $waveformB64 = $this->computeWaveformFromPcm($pcmBytes, (int) (strlen($pcmBytes) / 2));
                        }
                    }
                    @unlink($localFilePath);
                    $localFilePath = $oggPath;
                    $mediaUrl = '/storage/crm_media/' . $oggName;
                    $mimeType = 'audio/ogg; codecs=opus';
                    $fileSize = (int) @filesize($oggPath);
                } catch (\Throwable $e) {
                    Log::warning("CRM status voice transcode failed: " . $e->getMessage());
                    @unlink($oggPath);
                    @unlink($pcmPath);
                    return response()->json(['success' => false, 'message' => 'فشل تجهيز الملف الصوتي'], 500);
                }
            }

            $payload['localFilePath'] = $localFilePath;
            $payload['mimeType'] = $mimeType;
            if ($caption !== '') $payload['caption'] = $caption;
            if ($seconds) $payload['seconds'] = $seconds;
            if ($waveformB64) $payload['waveform'] = $waveformB64;
            if ($request->filled('background_color')) {
                $payload['backgroundColor'] = (string) $request->input('background_color');
            }
        }

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/status/send", $payload);
            $data = $res->json();
            if (!$res->successful() || !($data['success'] ?? false)) {
                Log::warning('CRM postStatus engine rejected: ' . ($data['message'] ?? ('HTTP ' . $res->status())));
                return response()->json([
                    'success' => false,
                    'message' => 'فشل نشر الحالة: ' . ($data['message'] ?? 'engine error'),
                ], 502);
            }

            $ownPn = preg_replace('/\D/', '', (string) $session->phone_number);
            $status = \App\Models\WhatsAppStatus::create([
                'user_id' => $session->user_id,
                'session_id' => $session->id,
                'poster_jid' => $ownPn . '@s.whatsapp.net',
                'poster_phone' => $ownPn,
                'poster_name' => 'أنا',
                'is_mine' => true,
                'message_id' => $data['messageId'],
                'type' => $type === 'voice' ? 'voice' : $type,
                'body' => $type === 'text' ? $text : ($caption !== '' ? $caption : null),
                'media_url' => $mediaUrl,
                'media_mime_type' => $mimeType,
                'media_size' => $fileSize,
                'posted_at' => now(),
                'expires_at' => now()->addHours(24),
                'audience' => $audience,
                'mentions' => $mentionJids ?: null,
                'post_ref' => $postRef !== '' ? $postRef : null,
            ]);

            // The final segment owns cleanup. Deleting only AFTER the engine
            // accepted and the row exists keeps a failed final segment fully
            // retryable from the same shared master.
            if ($sourceRow && $request->boolean('source_final')) {
                $this->deleteStatusSourceUpload($sourceRow);
            }

            try {
                event(new \App\Events\CrmRealtimeEvent($session->user_id, 'status.new', [
                    'status' => $status->toArray(),
                ]));
            } catch (\Throwable $e) {
                Log::debug('CRM broadcast (status.new) failed: ' . $e->getMessage());
            }

            $response = ['success' => true, 'status' => $status];
            if ($sourceRow) $response['source_upload_token'] = $sourceToken;
            return response()->json($response);
        } catch (\Throwable $e) {
            Log::error("CRM postStatus engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل نشر الحالة'], 500);
        }
    }

    /**
     * Delete one of OUR statuses for everyone — engine REVOKE fanned out to
     * the original audience. The row stays (deleted_at) so the owner still
     * sees it with a "محذوفة" badge — anti-delete, same as messages.
     */
    public function deleteStatus(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds();
        $status = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('id', $id)->firstOrFail();
        if (!$status->is_mine) {
            return response()->json(['success' => false, 'message' => 'لا يمكن حذف حالة ليست لك'], 403);
        }
        if ($status->deleted_at) {
            return response()->json(['success' => true, 'already_deleted' => true]);
        }

        $session = WhatsAppSession::find($status->session_id);
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً'], 400);
        }

        // REVOKE goes to the audience the post originally reached.
        $audience = is_array($status->audience) && count($status->audience)
            ? $status->audience
            : $this->statusAudienceJids($session, $this->normalizeStatusPrivacy($session->status_privacy ?: []));

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/status/delete", [
                'sessionId' => $session->session_token ?: (string) $session->id,
                'messageId' => $status->message_id,
                'statusJidList' => $audience,
            ]);
            if (!$res->successful() || !($res->json()['success'] ?? false)) {
                Log::warning('CRM deleteStatus engine rejected: ' . ($res->json()['message'] ?? ('HTTP ' . $res->status())));
                return response()->json(['success' => false, 'message' => 'فشل حذف الحالة'], 502);
            }
        } catch (\Throwable $e) {
            Log::error("CRM deleteStatus engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل حذف الحالة'], 500);
        }

        $status->update(['deleted_at' => now()]);
        try {
            event(new \App\Events\CrmRealtimeEvent($status->user_id, 'status.deleted', [
                'status_id' => $status->id,
                'poster_phone' => $status->poster_phone,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (status.deleted) failed: ' . $e->getMessage());
        }
        return response()->json(['success' => true]);
    }

    /**
     * "شوهدت من N" — viewers of one of OUR statuses with names resolved
     * from saved contacts. Only the owner can open this.
     */
    public function getStatusViewers(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds();
        $status = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('id', $id)->firstOrFail();
        if (!$status->is_mine) {
            return response()->json(['success' => false, 'message' => 'قائمة المشاهدين متاحة لحالاتك فقط'], 403);
        }

        $viewers = \App\Models\WhatsAppStatusViewer::where('status_id', $status->id)
            ->orderByDesc('viewed_at')->get();
        $contacts = WhatsAppConversation::where('user_id', $status->user_id)
            ->whereIn('contact_phone', $viewers->pluck('viewer_phone')->all())
            ->get()->keyBy('contact_phone');
        // Unsaved viewers still have a name in WhatsApp's sheet — their
        // pushname (~notify name) collected from incoming stanzas.
        $pushnames = DB::table('whatsapp_pushnames')
            ->whereIn('jid', $viewers->map(fn ($v) => $v->viewer_phone . '@s.whatsapp.net')->all())
            ->pluck('pushname', 'jid');

        return response()->json([
            'success' => true,
            'count' => $viewers->count(),
            'viewers' => $viewers->map(function ($v) use ($contacts, $pushnames) {
                $c = $contacts->get($v->viewer_phone);
                $saved = ($c && $c->contact_name && !preg_match('/^\+?\d+$/', trim($c->contact_name)))
                    ? $c->contact_name : null;
                return [
                    'viewer_phone' => $v->viewer_phone,
                    'name' => $saved
                        ?? ($pushnames[$v->viewer_phone . '@s.whatsapp.net'] ?? null)
                        ?? ('+' . $v->viewer_phone),
                    'conversation_id' => $c?->id,
                    'avatar' => $c?->contact_avatar,
                    'viewed_at' => $v->viewed_at?->toIso8601String(),
                    'liked_at' => $v->liked_at?->toIso8601String(),
                    'reaction' => $v->reaction,
                ];
            })->values(),
        ]);
    }

    /**
     * Reply to someone's status — a normal DM to the poster whose quote
     * points at the status stanza (remoteJid=status@broadcast), exactly
     * like replying from WhatsApp's status viewer.
     */
    public function replyStatus(Request $request, $id)
    {
        $data = $request->validate([
            'text' => 'required|string|max:4000',
        ]);
        $allowed = $this->getAllowedSessionIds();
        $status = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('id', $id)->firstOrFail();
        if ($status->is_mine) {
            return response()->json(['success' => false, 'message' => 'لا يمكن الرد على حالتك'], 422);
        }

        $session = WhatsAppSession::whereIn('id', $allowed)->find($status->session_id)
            ?: $this->pickStatusSession($request, $allowed);
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً'], 400);
        }

        $owner = $this->resolveOwner();
        try {
            $this->subscriptionService->assertCanSendMessage($owner);
        } catch (\RuntimeException $e) {
            return response()->json([
                'success' => false,
                'message' => $e->getMessage(),
                'code' => 'MESSAGE_LIMIT_REACHED',
            ], 403);
        }

        $posterPhone = preg_replace('/\D/', '', (string) $status->poster_phone);
        $conv = WhatsAppConversation::where('session_id', $session->id)
            ->where('contact_phone', $posterPhone)->first()
            ?? WhatsAppConversation::where('user_id', $session->user_id)
                ->where('contact_phone', $posterPhone)->first();
        if (!$conv) {
            $conv = WhatsAppConversation::create([
                'user_id' => $session->user_id,
                'session_id' => $session->id,
                'contact_jid' => $status->poster_jid ?: ($posterPhone . '@s.whatsapp.net'),
                'contact_phone' => $posterPhone,
                'contact_name' => $status->poster_name,
                'last_message_at' => now(),
            ]);
        }

        // Quote points at the status stanza itself — the phone renders it as
        // a status reply (thumbnail + "حالة" context), not a chat quote.
        $quotedMessage = match ($status->type) {
            'image' => ['imageMessage' => ['caption' => (string) ($status->body ?? ''), 'mimetype' => $status->media_mime_type ?: 'image/jpeg']],
            'video' => ['videoMessage' => ['caption' => (string) ($status->body ?? ''), 'mimetype' => $status->media_mime_type ?: 'video/mp4']],
            'voice', 'audio' => ['audioMessage' => ['mimetype' => $status->media_mime_type ?: 'audio/ogg; codecs=opus', 'ptt' => true]],
            default => ['extendedTextMessage' => ['text' => (string) ($status->body ?? '')]],
        };
        $replyTo = [
            'stanzaId' => $status->message_id,
            'participant' => $status->poster_jid ?: ($posterPhone . '@s.whatsapp.net'),
            'remoteJid' => 'status@broadcast',
            'quotedMessage' => $quotedMessage,
        ];

        $text = trim($data['text']);
        $idemKey = 'streply_' . (string) Str::uuid();
        $msgRecord = WhatsAppMessage::create([
            'user_id' => $session->user_id,
            'session_id' => $session->id,
            'conversation_id' => $conv->id,
            'direction' => 'outgoing',
            'message' => $text,
            'message_type' => 'text',
            'status' => WhatsAppMessage::STATUS_PENDING,
            'sent_by_user_id' => Auth::id(),
            'reply_to_id' => $status->message_id,
            'origin' => WhatsAppMessage::ORIGIN_CRM_HUMAN,
            'idempotency_key' => $idemKey,
            'timestamp' => now(),
            'payload' => [
                'status_reply' => [
                    'status_id' => $status->id,
                    'type' => $status->type,
                    'body' => $status->body,
                    'media_url' => $status->media_url,
                    'poster_name' => $status->poster_name,
                ],
            ],
        ]);

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-message", [
                'sessionId' => $session->session_token ?: (string) $session->id,
                'to' => $this->resolveDestJid($conv),
                'message' => $text,
                'type' => 'text',
                'clientMessageId' => $idemKey,
                'replyTo' => $replyTo,
                ...$this->peerLidParams($this->resolveDestJid($conv)),
            ]);
            $engineData = $res->json();
            if (!$res->successful() || !($engineData['success'] ?? false)) {
                $msgRecord->update([
                    'status' => WhatsAppMessage::STATUS_FAILED,
                    'error_message' => (string) ($engineData['message'] ?? ('HTTP ' . $res->status())),
                ]);
                return response()->json(['success' => false, 'message' => 'فشل إرسال الرد'], 502);
            }
            $msgRecord->update([
                'message_id' => $engineData['messageId'] ?? null,
                'status' => WhatsAppMessage::STATUS_SENT,
                'sent_at' => now(),
            ]);
            $conv->update([
                'last_message' => mb_substr($text, 0, 200),
                'last_message_at' => now(),
                'last_message_direction' => 'outgoing',
            ]);
            return response()->json(['success' => true, 'message' => $msgRecord->fresh()]);
        } catch (\Throwable $e) {
            $msgRecord->update([
                'status' => WhatsAppMessage::STATUS_FAILED,
                'error_message' => $e->getMessage(),
            ]);
            Log::error("CRM replyStatus engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل إرسال الرد'], 500);
        }
    }

    /**
     * Like / react to a status — the engine fans a reactionMessage (keyed to
     * status@broadcast + poster participant) to the poster's devices only.
     * Empty emoji removes our reaction.
     */
    public function reactStatus(Request $request, $id)
    {
        $request->validate(['emoji' => 'nullable|string|max:8']);
        $allowed = $this->getAllowedSessionIds();
        $status = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('id', $id)->firstOrFail();
        if ($status->is_mine) {
            return response()->json(['success' => false, 'message' => 'لا يمكن التفاعل مع حالتك'], 422);
        }

        $session = WhatsAppSession::whereIn('id', $allowed)->find($status->session_id)
            ?: $this->pickStatusSession($request, $allowed);
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً'], 400);
        }

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/status/react", [
                'sessionId' => $session->session_token ?: (string) $session->id,
                'posterJid' => $status->poster_jid ?: ($status->poster_phone . '@s.whatsapp.net'),
                'messageId' => $status->message_id,
                'emoji' => (string) $request->input('emoji', '❤️'),
            ]);
            if (!$res->successful() || !($res->json()['success'] ?? false)) {
                Log::warning('CRM reactStatus engine rejected: ' . ($res->json()['message'] ?? ('HTTP ' . $res->status())));
                return response()->json(['success' => false, 'message' => 'فشل التفاعل'], 502);
            }
        } catch (\Throwable $e) {
            Log::error("CRM reactStatus engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل التفاعل'], 500);
        }

        $emoji = trim((string) $request->input('emoji', '❤️'));
        $status->update(['my_reaction' => $emoji !== '' ? $emoji : null]);
        return response()->json(['success' => true, 'my_reaction' => $status->my_reaction]);
    }

    /**
     * WhatsApp's silent mute — the poster drops to a collapsed "الحالات التي
     * تم كتمها" section. Per CRM user, exactly like muting on your own phone.
     */
    public function muteStatusPoster(Request $request)
    {
        $data = $request->validate(['poster_phone' => 'required|string|max:40']);
        $phone = preg_replace('/\D/', '', $data['poster_phone']);
        \App\Models\WhatsAppStatusMute::updateOrCreate([
            'user_id' => Auth::id(),
            'poster_phone' => $phone,
        ]);
        return response()->json(['success' => true]);
    }

    public function unmuteStatusPoster(Request $request)
    {
        $data = $request->validate(['poster_phone' => 'required|string|max:40']);
        $phone = preg_replace('/\D/', '', $data['poster_phone']);
        \App\Models\WhatsAppStatusMute::where('user_id', Auth::id())
            ->where('poster_phone', $phone)->delete();
        return response()->json(['success' => true]);
    }

    /**
     * Save the status privacy (جمهور الحالة) on the session — used for every
     * subsequent post until changed. The composer also sends it inline.
     */
    public function saveStatusPrivacy(Request $request)
    {
        $data = $request->validate([
            'session_id' => 'required|integer',
            'mode' => 'required|string|in:contacts,except,only',
            'list' => 'nullable|array|max:2000',
        ]);
        $allowed = $this->getAllowedSessionIds();
        $session = WhatsAppSession::whereIn('id', $allowed)->findOrFail((int) $data['session_id']);
        $privacy = $this->normalizeStatusPrivacy(['mode' => $data['mode'], 'list' => $data['list'] ?? []]);
        $session->update(['status_privacy' => $privacy]);
        return response()->json(['success' => true, 'privacy' => $privacy]);
    }

    /**
     * Forward a status (ours or a contact's) to a chat — sends the stored
     * media/text as a normal forwarded message.
     */
    public function forwardStatus(Request $request, $id)
    {
        $data = $request->validate(['conversation_id' => 'required|integer']);
        $allowed = $this->getAllowedSessionIds();
        $status = \App\Models\WhatsAppStatus::whereIn('session_id', $allowed)
            ->where('id', $id)->firstOrFail();
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)
            ->where('id', (int) $data['conversation_id'])->firstOrFail();
        if ($locker = $this->conversationLocker($conv, $request->user())) {
            return $this->lockedResponse($locker);
        }

        $session = $conv->session;
        if (!$session || !$this->sessionIsLive($session)) {
            return response()->json(['success' => false, 'message' => 'الجهاز غير متصل حالياً'], 400);
        }
        $dest = $this->resolveDestJid($conv);
        $token = $session->session_token ?: (string) $session->id;

        try {
            if ($status->media_url) {
                $rel = ltrim((string) $status->media_url, '/');
                $local = public_path($rel);
                if (!is_file($local)) {
                    return response()->json(['success' => false, 'message' => 'ملف الحالة غير متاح محلياً'], 422);
                }
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-media", [
                    'sessionId' => $token,
                    'to' => $dest,
                    'type' => $status->type === 'voice' ? 'voice' : $status->type,
                    'caption' => $status->body,
                    'localFilePath' => $local,
                    'mimeType' => $status->media_mime_type,
                    'isForwarded' => true,
                    ...$this->peerLidParams($dest),
                ]);
            } else {
                $res = $this->engineClient()->post("{$this->engineUrl}/api/whatsapp/send-message", [
                    'sessionId' => $token,
                    'to' => $dest,
                    'message' => (string) $status->body,
                    'type' => 'text',
                    'isForwarded' => true,
                    ...$this->peerLidParams($dest),
                ]);
            }
            $engineData = $res->json();
            if (!$res->successful() || !($engineData['success'] ?? false)) {
                return response()->json(['success' => false, 'message' => 'فشل إعادة التوجيه'], 502);
            }
            return response()->json(['success' => true, 'messageId' => $engineData['messageId'] ?? null]);
        } catch (\Throwable $e) {
            Log::error("CRM forwardStatus engine error: " . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'فشل إعادة التوجيه'], 500);
        }
    }

    // ---- Snooze / remind-me-later ----------------------------------------

    /**
     * Park a chat until a future moment — it leaves every normal tab and
     * resurfaces by itself once snoozed_until passes.
     */
    public function snoozeConversation(Request $request, $id)
    {
        $data = $request->validate([
            'minutes' => 'nullable|integer|min:1|max:43200',
            'until' => 'nullable|date|after:now',
        ]);
        if (empty($data['minutes']) && empty($data['until'])) {
            $data['minutes'] = 120;
        }

        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($id);
        if ($locker = $this->conversationLocker($conv, $request->user())) {
            return $this->lockedResponse($locker);
        }

        $until = !empty($data['until'])
            ? \Carbon\Carbon::parse($data['until'])
            : now()->addMinutes((int) $data['minutes']);
        $conv->update([
            'snoozed_until' => $until,
            'snoozed_by' => $request->user()->id,
        ]);
        $this->broadcastConversation($conv->refresh());

        return response()->json([
            'success' => true,
            'snoozed_until' => $until->toIso8601String(),
        ]);
    }

    public function unsnoozeConversation(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($id);
        if ($locker = $this->conversationLocker($conv, $request->user())) {
            return $this->lockedResponse($locker);
        }
        $conv->update(['snoozed_until' => null, 'snoozed_by' => null]);
        $this->broadcastConversation($conv->refresh());
        return response()->json(['success' => true]);
    }

    // ---- Internal conversation notes --------------------------------------

    public function getNotes(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($id);
        if (CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }
        $notes = \App\Models\CrmConversationNote::where('conversation_id', $conv->id)
            ->whereNull('crm_hidden_at')
            ->with('author:id,name')
            ->orderBy('id')
            ->get()
            ->map(fn ($n) => [
                'id' => $n->id,
                'body' => $n->body,
                'created_at' => $n->created_at?->toIso8601String(),
                'author' => $n->author ? ['id' => $n->author->id, 'name' => $n->author->name] : null,
            ]);
        return response()->json(['success' => true, 'notes' => $notes]);
    }

    public function addNote(Request $request, $id)
    {
        $data = $request->validate(['body' => 'required|string|max:2000']);
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($id);
        if (CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }
        $note = \App\Models\CrmConversationNote::create([
            'conversation_id' => $conv->id,
            'user_id' => $request->user()->id,
            'body' => trim($data['body']),
        ]);

        try {
            event(new \App\Events\CrmRealtimeEvent($conv->user_id, 'conversation.note', [
                'conversation_id' => $conv->id,
                'note_id' => $note->id,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (note) failed: ' . $e->getMessage());
        }

        $note->load('author:id,name');
        return response()->json([
            'success' => true,
            'note' => [
                'id' => $note->id,
                'body' => $note->body,
                'created_at' => $note->created_at?->toIso8601String(),
                'author' => $note->author ? ['id' => $note->author->id, 'name' => $note->author->name] : null,
            ],
        ]);
    }

    public function deleteNote(Request $request, $id)
    {
        $note = \App\Models\CrmConversationNote::findOrFail($id);
        $user = $request->user();
        // Agents may only remove their own notes; owners/admins clean any.
        if ($user->crm_role === 'agent' && $note->user_id !== $user->id) {
            return response()->json(['success' => false, 'message' => 'غير مسموح'], 403);
        }
        $allowed = $this->getAllowedSessionIds($user);
        WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($note->conversation_id);
        $note->delete();
        return response()->json(['success' => true]);
    }

    // ---- Message internal note (team-only, pinned under the bubble) -------

    /** Set/clear the internal team note on a single message row. */
    public function setMessageNote(Request $request, $id)
    {
        $data = $request->validate(['note' => 'nullable|string|max:2000']);
        $message = WhatsAppMessage::findOrFail($id);
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)
            ->findOrFail($message->conversation_id);
        if ($message->crm_hidden_at || CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json(['success' => false, 'message' => 'الرسالة غير متاحة في التطبيق'], 404);
        }

        $note = trim((string) ($data['note'] ?? ''));
        $message->update([
            'internal_note' => $note !== '' ? $note : null,
            'internal_note_by' => $note !== '' ? $request->user()->name : null,
        ]);

        try {
            event(new \App\Events\CrmRealtimeEvent($conv->user_id, 'message.note', [
                'conversation_id' => $conv->id,
                'message_id' => $message->id,
                'internal_note' => $message->internal_note,
                'internal_note_by' => $message->internal_note_by,
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (message note) failed: ' . $e->getMessage());
        }

        return response()->json([
            'success' => true,
            'internal_note' => $message->internal_note,
            'internal_note_by' => $message->internal_note_by,
        ]);
    }

    // ---- Scheduled messages ------------------------------------------------

    public function scheduleMessage(Request $request)
    {
        $data = $request->validate([
            'conversation_id' => 'required|integer',
            'body' => 'required|string|max:4000',
            'send_at' => 'required|date|after:now|before:' . now()->addDays(30)->toIso8601String(),
        ]);
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)
            ->findOrFail($data['conversation_id']);
        if (CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }
        if ($locker = $this->conversationLocker($conv, $request->user())) {
            return $this->lockedResponse($locker);
        }

        $row = \App\Models\CrmScheduledMessage::create([
            'user_id' => $request->user()->id,
            'conversation_id' => $conv->id,
            'body' => trim($data['body']),
            'send_at' => \Carbon\Carbon::parse($data['send_at']),
        ]);

        return response()->json([
            'success' => true,
            'scheduled' => [
                'id' => $row->id,
                'body' => $row->body,
                'send_at' => $row->send_at->toIso8601String(),
                'status' => $row->status,
            ],
        ]);
    }

    public function listScheduledMessages(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($id);
        if (CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }
        $rows = \App\Models\CrmScheduledMessage::where('conversation_id', $conv->id)
            ->where('status', 'pending')
            ->with('user:id,name')
            ->orderBy('send_at')
            ->get()
            ->map(fn ($r) => [
                'id' => $r->id,
                'body' => $r->body,
                'send_at' => $r->send_at->toIso8601String(),
                'status' => $r->status,
                'by' => $r->user?->name,
            ]);
        return response()->json(['success' => true, 'scheduled' => $rows]);
    }

    public function cancelScheduledMessage(Request $request, $id)
    {
        $row = \App\Models\CrmScheduledMessage::findOrFail($id);
        $user = $request->user();
        if ($user->crm_role === 'agent' && $row->user_id !== $user->id) {
            return response()->json(['success' => false, 'message' => 'غير مسموح'], 403);
        }
        $allowed = $this->getAllowedSessionIds($user);
        WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($row->conversation_id);
        if ($row->status === 'pending') {
            $row->update(['status' => 'canceled']);
        }
        return response()->json(['success' => true]);
    }

    /**
     * Global scheduled-message center — every pending row across the
     * caller's visible conversations, with the chat it belongs to so the
     * app can group/jump without opening each thread.
     */
    public function listAllScheduledMessages(Request $request)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $rows = \App\Models\CrmScheduledMessage::where('status', 'pending')
            ->whereIn(
                'conversation_id',
                WhatsAppConversation::whereIn('session_id', $allowed)->select('id')
            )
            ->with([
                'user:id,name',
                'conversation:id,session_id,contact_jid,contact_name,contact_phone,contact_avatar,is_group',
            ])
            ->orderBy('send_at')
            ->limit(300)
            ->get()
            ->map(fn ($r) => [
                'id' => $r->id,
                'body' => $r->body,
                'send_at' => $r->send_at->toIso8601String(),
                'status' => $r->status,
                'by' => $r->user?->name,
                'conversation' => $r->conversation ? [
                    'id' => $r->conversation->id,
                    'session_id' => $r->conversation->session_id,
                    'contact_jid' => $r->conversation->contact_jid,
                    'contact_name' => $r->conversation->contact_name,
                    'contact_phone' => $r->conversation->contact_phone,
                    'contact_avatar' => $r->conversation->contact_avatar,
                    'is_group' => (bool) $r->conversation->is_group,
                ] : null,
            ]);
        return response()->json(['success' => true, 'scheduled' => $rows]);
    }

    /** Move a pending row to a new send_at (agents only their own). */
    public function rescheduleScheduledMessage(Request $request, $id)
    {
        $data = $request->validate([
            'send_at' => 'required|date|after:now|before:' . now()->addDays(30)->toIso8601String(),
        ]);
        $row = \App\Models\CrmScheduledMessage::findOrFail($id);
        $user = $request->user();
        if ($user->crm_role === 'agent' && $row->user_id !== $user->id) {
            return response()->json(['success' => false, 'message' => 'غير مسموح'], 403);
        }
        $allowed = $this->getAllowedSessionIds($user);
        WhatsAppConversation::whereIn('session_id', $allowed)->findOrFail($row->conversation_id);
        if ($row->status !== 'pending') {
            return response()->json(['success' => false, 'message' => 'الرسالة اتبعتت أو اتلغت بالفعل'], 409);
        }
        $row->update(['send_at' => \Carbon\Carbon::parse($data['send_at'])]);
        return response()->json([
            'success' => true,
            'scheduled' => [
                'id' => $row->id,
                'body' => $row->body,
                'send_at' => $row->send_at->toIso8601String(),
                'status' => $row->status,
            ],
        ]);
    }

    // ---- Manager alerts -----------------------------------------------------

    /** Alert preferences for the owner's account — defaults when unset. */
    public function getAlertPrefs(Request $request)
    {
        $owner = $this->resolveOwner();
        $pref = \App\Models\CrmAlertPref::where('owner_id', $owner->id)->first();
        return response()->json([
            'success' => true,
            'prefs' => [
                'enabled' => $pref?->enabled ?? true,
                'alert_wait' => $pref?->alert_wait ?? true,
                'wait_minutes' => $pref?->wait_minutes ?? 10,
                'alert_device_down' => $pref?->alert_device_down ?? true,
                'alert_agent_cap' => $pref?->alert_agent_cap ?? true,
                'keywords' => $pref?->keywords ?? [],
                'daily_report_at' => $pref?->daily_report_at,
            ],
        ]);
    }

    public function updateAlertPrefs(Request $request)
    {
        $data = $request->validate([
            'enabled' => 'nullable|boolean',
            'alert_wait' => 'nullable|boolean',
            'wait_minutes' => 'nullable|integer|min:1|max:1440',
            'alert_device_down' => 'nullable|boolean',
            'alert_agent_cap' => 'nullable|boolean',
            'keywords' => 'nullable|array|max:20',
            'keywords.*' => 'string|max:80',
            'daily_report_at' => 'nullable|date_format:H:i',
        ]);
        $owner = $this->resolveOwner();
        $pref = \App\Models\CrmAlertPref::updateOrCreate(
            ['owner_id' => $owner->id],
            collect($data)->only([
                'enabled', 'alert_wait', 'wait_minutes', 'alert_device_down',
                'alert_agent_cap', 'keywords', 'daily_report_at',
            ])->toArray()
        );
        return response()->json(['success' => true, 'prefs' => $pref]);
    }

    /** Alerts inbox — newest first, with the unread count for the badge. */
    public function listAlerts(Request $request)
    {
        $owner = $this->resolveOwner();
        $rows = \App\Models\CrmAlert::where('owner_id', $owner->id)
            ->orderByDesc('id')
            ->paginate(40);
        $unread = \App\Models\CrmAlert::where('owner_id', $owner->id)
            ->whereNull('read_at')->count();
        return response()->json([
            'success' => true,
            'alerts' => $rows->items(),
            'unread' => $unread,
            'pagination' => [
                'current_page' => $rows->currentPage(),
                'last_page' => $rows->lastPage(),
                'total' => $rows->total(),
            ],
        ]);
    }

    /** Mark alerts read — one id or everything when omitted. */
    public function markAlertsRead(Request $request)
    {
        $owner = $this->resolveOwner();
        $q = \App\Models\CrmAlert::where('owner_id', $owner->id)->whereNull('read_at');
        if ($request->filled('id')) {
            $q->where('id', (int) $request->input('id'));
        }
        $q->update(['read_at' => now()]);
        return response()->json(['success' => true]);
    }

    /** Owner-scoped audit trail — who did what, on which conversation. */
    public function auditLogs(Request $request)
    {
        $owner = $this->resolveOwner();
        $query = \DB::table('crm_audit_logs')->where('owner_id', $owner->id)->orderByDesc('id');
        if ($request->filled('action')) {
            $query->where('action', $request->input('action'));
        }
        if ($q = trim((string) $request->input('q'))) {
            $query->where('actor_name', 'like', "%{$q}%");
        }
        $rows = $query->paginate(40);
        return response()->json([
            'success' => true,
            'logs' => $rows->items(),
            'actions' => \DB::table('crm_audit_logs')->where('owner_id', $owner->id)
                ->distinct()->orderBy('action')->pluck('action'),
            'pagination' => [
                'current_page' => $rows->currentPage(),
                'last_page' => $rows->lastPage(),
                'total' => $rows->total(),
            ],
        ]);
    }

    /** End-of-day snapshot: volume, resolutions, per-agent ranking, peak hour. */
    public function dailyReport(Request $request)
    {
        $owner = $this->resolveOwner();
        $allowed = $this->getAllowedSessionIds();
        $date = $request->input('date') ?: now()->toDateString();
        try {
            $day = \Carbon\Carbon::parse($date)->startOfDay();
        } catch (\Throwable $e) {
            $day = now()->startOfDay();
        }
        $end = (clone $day)->endOfDay();

        $base = fn () => WhatsAppMessage::whereIn('session_id', $allowed)
            ->whereBetween('created_at', [$day, $end]);
        $sent = $base()->where('direction', 'outgoing')->count();
        $received = $base()->where('direction', 'incoming')->count();

        // Peak hour by combined volume.
        $peak = $base()
            ->selectRaw('HOUR(created_at) AS h, COUNT(*) AS c')
            ->groupBy('h')->orderByDesc('c')->first();

        $resolvedRows = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereNotNull('resolved_at')
            ->whereBetween('resolved_at', [$day, $end])
            ->get(['resolved_by', 'handle_seconds']);
        $resolved = $resolvedRows->count();

        // Per-agent ranking by messages sent (audit log tracks actors).
        $memberIds = User::where('crm_parent_id', $owner->id)->pluck('id')->push($owner->id);
        $sends = \DB::table('crm_audit_logs')
            ->where('owner_id', $owner->id)
            ->whereIn('action', ['message.send', 'message.forward'])
            ->whereIn('actor_id', $memberIds)
            ->whereBetween('created_at', [$day, $end])
            ->selectRaw('actor_id, COUNT(*) AS c')
            ->groupBy('actor_id')
            ->pluck('c', 'actor_id');
        $resolvedCounts = $resolvedRows->groupBy('resolved_by')->map->count();
        $names = User::whereIn('id', $memberIds)->pluck('name', 'id');
        $ranking = $memberIds->map(fn ($id) => [
            'id' => $id,
            'name' => $names[$id] ?? '—',
            'messages_sent' => (int) ($sends[$id] ?? 0),
            'resolved' => (int) ($resolvedCounts[$id] ?? 0),
        ])->sortByDesc('messages_sent')->values();

        return response()->json([
            'success' => true,
            'report' => [
                'date' => $day->toDateString(),
                'sent' => $sent,
                'received' => $received,
                'resolved' => $resolved,
                'open' => WhatsAppConversation::whereIn('session_id', $allowed)->whereNull('resolved_at')->count(),
                'peak_hour' => $peak ? (int) $peak->h : null,
                'avg_handle_seconds' => ($h = $resolvedRows->whereNotNull('handle_seconds'))->isNotEmpty()
                    ? (int) round($h->avg('handle_seconds')) : null,
                'ranking' => $ranking,
            ],
        ]);
    }

    // ---- Translation --------------------------------------------------------

    /** Server-side translate proxy — Google free endpoint, cached 24h. */
    public function translate(Request $request)
    {
        $data = $request->validate([
            'text' => 'required|string|max:3000',
            'target' => 'nullable|string|max:5',
        ]);
        $target = preg_replace('/[^a-z-]/i', '', $data['target'] ?? 'ar') ?: 'ar';
        $text = $data['text'];
        $cacheKey = 'crm_translate_' . sha1($target . '|' . $text);
        if ($hit = Cache::get($cacheKey)) {
            return response()->json(['success' => true] + $hit);
        }

        try {
            $res = \Illuminate\Support\Facades\Http::timeout(8)->get(
                'https://translate.googleapis.com/translate_a/single',
                [
                    'client' => 'gtx',
                    'sl' => 'auto',
                    'tl' => $target,
                    'dt' => 't',
                    'q' => $text,
                ]
            );
            $arr = $res->json();
            $translated = collect($arr[0] ?? [])->map(fn ($seg) => $seg[0] ?? '')->implode('');
            $out = ['translated' => $translated !== '' ? $translated : $text, 'lang' => $arr[2] ?? null];
            Cache::put($cacheKey, $out, now()->addDay());
            return response()->json(['success' => true] + $out);
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'message' => 'الترجمة غير متاحة الآن'], 502);
        }
    }

    // ---- Reply privately (group member → direct chat) ------------------------

    /** Resolve a group sender (PN or @lid) to a 1:1 conversation. */
    public function openMemberConversation(Request $request)
    {
        $data = $request->validate([
            'conversation_id' => 'required|integer', // the group
            'sender' => 'required|string|max:80',
        ]);
        $allowed = $this->getAllowedSessionIds($request->user());
        $group = WhatsAppConversation::whereIn('session_id', $allowed)
            ->findOrFail($data['conversation_id']);

        $sender = $data['sender'];
        // LID senders resolve through the lid→pn map; a raw PN passes through.
        if (str_ends_with($sender, '@lid') || strlen(preg_replace('/\D/', '', $sender)) >= 15) {
            $lidJid = str_ends_with($sender, '@lid') ? $sender : $sender . '@lid';
            $pn = \Illuminate\Support\Facades\DB::table('whatsapp_lid_mappings')
                ->where('lid', $lidJid)->value('pn');
            if (!$pn || !str_ends_with($pn, '@s.whatsapp.net')) {
                return response()->json(['success' => false, 'message' => 'تعذر تحديد رقم العضو'], 404);
            }
            $sender = $pn;
        }
        $digits = preg_replace('/\D/', '', explode('@', $sender)[0]);
        if (strlen($digits) < 7) {
            return response()->json(['success' => false, 'message' => 'تعذر تحديد رقم العضو'], 404);
        }
        $jid = $digits . '@s.whatsapp.net';

        $conv = WhatsAppConversation::where('session_id', $group->session_id)
            ->where(function ($q) use ($jid, $digits) {
                $q->where('contact_jid', $jid)->orWhere('contact_phone', $digits);
            })
            ->first();
        if (!$conv) {
            $conv = WhatsAppConversation::create([
                'session_id' => $group->session_id,
                'user_id' => $group->user_id,
                'contact_jid' => $jid,
                'contact_phone' => $digits,
                'contact_name' => '+' . $digits,
            ]);
        }
        return response()->json(['success' => true, 'conversation' => $conv]);
    }

    // ---- Custom chat lists (WhatsApp-style filter lists) ------------------

    /** GET the agent's lists with member conversation ids. */
    public function getChatLists(Request $request)
    {
        $lists = \App\Models\CrmChatList::where('owner_id', $request->user()->id)
            ->orderBy('id')
            ->with('items:conversation_id,list_id')
            ->get()
            ->map(fn ($l) => [
                'id' => $l->id,
                'name' => $l->name,
                'color' => $l->color,
                'conversation_ids' => $l->items->pluck('conversation_id')->values(),
            ]);
        return response()->json(['success' => true, 'lists' => $lists]);
    }

    /** Create a list (optionally with members) or add members to an existing one. */
    public function saveChatList(Request $request)
    {
        $data = $request->validate([
            'id' => 'nullable|integer',
            'name' => 'required|string|max:100',
            'color' => 'nullable|string|max:20|regex:/^#[0-9a-fA-F]{6}$/',
            'conversation_ids' => 'nullable|array|max:500',
            'conversation_ids.*' => 'integer',
        ]);
        $allowed = $this->getAllowedSessionIds($request->user());
        $list = !empty($data['id'])
            ? \App\Models\CrmChatList::where('owner_id', $request->user()->id)->findOrFail($data['id'])
            : new \App\Models\CrmChatList(['owner_id' => $request->user()->id]);
        $list->name = $data['name'];
        if (array_key_exists('color', $data)) {
            $list->color = $data['color'];
        }
        $list->save();

        $convIds = WhatsAppConversation::whereIn('session_id', $allowed)
            ->whereIn('id', $data['conversation_ids'] ?? [])->pluck('id');
        foreach ($convIds as $cid) {
            \App\Models\CrmChatListItem::firstOrCreate(['list_id' => $list->id, 'conversation_id' => $cid]);
        }
        return response()->json(['success' => true, 'list' => [
            'id' => $list->id, 'name' => $list->name, 'color' => $list->color,
            'conversation_ids' => $list->items()->pluck('conversation_id')->values(),
        ]]);
    }

    public function deleteChatList(Request $request, $id)
    {
        $list = \App\Models\CrmChatList::where('owner_id', $request->user()->id)->findOrFail($id);
        $list->items()->delete();
        $list->delete();
        return response()->json(['success' => true]);
    }

    public function removeChatListMembers(Request $request, $id)
    {
        $data = $request->validate(['conversation_ids' => 'required|array|max:500', 'conversation_ids.*' => 'integer']);
        $list = \App\Models\CrmChatList::where('owner_id', $request->user()->id)->findOrFail($id);
        $list->items()->whereIn('conversation_id', $data['conversation_ids'])->delete();
        return response()->json(['success' => true]);
    }

    /** Toggle a message star (CRM-local — not synced back to WhatsApp). */
    public function toggleMessageStar(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $message = WhatsAppMessage::where('id', $id)->firstOrFail();
        if ($message->crm_hidden_at) {
            return response()->json(['success' => false, 'message' => 'الرسالة غير متاحة في التطبيق'], 404);
        }
        $conv = WhatsAppConversation::where('id', $message->conversation_id)
            ->whereIn('session_id', $allowed)->firstOrFail();
        $message->starred_at = $message->starred_at ? null : now();
        $message->starred_by_user_id = $message->starred_at ? $request->user()->id : null;
        $message->save();
        return response()->json([
            'success' => true,
            'starred' => (bool) $message->starred_at,
            'starred_by' => $message->starred_by_user_id ? [
                'id' => $request->user()->id,
                'name' => $request->user()->name,
            ] : null,
        ]);
    }

    /** Every starred message across all sessions this user can see. */
    public function getGlobalStarredMessages(Request $request)
    {
        $user = $request->user();
        $allowed = $this->getAllowedSessionIds($user);

        $messages = WhatsAppMessage::query()
            ->whereNotNull('starred_at')
            ->whereNull('crm_hidden_at')
            ->whereHas('conversation', function ($q) use ($allowed, $user) {
                $q->whereIn('session_id', $allowed);
                $this->applyAgentVisibility($q, $user);
            })
            ->with([
                'conversation:id,session_id,user_id,contact_jid,contact_name,contact_username,contact_phone,contact_avatar,assigned_agent_id,last_message_at,unread_count,archived_at,is_pinned',
                'starredBy:id,name',
            ])
            ->orderBy('starred_at', 'desc')
            ->orderBy('id', 'desc')
            ->limit(300)
            ->get();

        $items = $messages->map(function ($m) {
            $conv = $m->conversation;
            return [
                'id' => $m->id,
                'message_id' => $m->message_id,
                'conversation_id' => $m->conversation_id,
                'message' => $m->message,
                'message_type' => $m->message_type,
                'media_url' => $m->media_url,
                'media_mime_type' => $m->media_mime_type,
                'media_size' => $m->media_size,
                'media_meta' => $m->media_meta,
                'media_caption' => $m->media_caption,
                'direction' => $m->direction,
                'sender_name' => $m->sender_name,
                'timestamp' => $m->timestamp,
                'starred_at' => $m->starred_at,
                'starred_by' => $m->starredBy ? [
                    'id' => $m->starredBy->id,
                    'name' => $m->starredBy->name,
                ] : null,
                'conversation' => $conv ? [
                    'id' => $conv->id,
                    'contact_jid' => $conv->contact_jid,
                    'contact_name' => $conv->contact_name,
                    'contact_username' => $conv->contact_username,
                    'contact_phone' => $conv->contact_phone,
                    'contact_avatar' => $conv->contact_avatar,
                    'is_group' => $this->isGroupConv($conv),
                    'assigned_agent_id' => $conv->assigned_agent_id,
                    'session_id' => $conv->session_id,
                    'last_message_at' => $conv->last_message_at,
                    'unread_count' => $conv->unread_count,
                    'archived_at' => $conv->archived_at,
                    'is_pinned' => $conv->is_pinned,
                ] : null,
            ];
        })->values();

        return response()->json(['success' => true, 'messages' => $items]);
    }

    /**
     * Global media library — every media/document/link message across all
     * sessions the caller can see, newest-first, in the same split the
     * WhatsApp "Media, links and docs" sheet uses: `media` = photos + videos,
     * `docs` = files & audio, `links` = URL-bearing texts. Each row carries
     * its conversation + who sent it (employee for outgoing rows, "WhatsApp"
     * when it went out from the phone directly, the contact for incoming).
     * `before_id` pages backwards by the (timestamp,id) tuple — history-sync
     * rows can carry ids opposite to real time, same rule getMessages uses.
     */
    /**
     * The tenant's sticker library — auto-captured from sticker traffic plus
     * manually favorited rows. The GET lazily folds the newest sticker
     * messages into the library before listing, so the picker is always
     * up-to-date without ingestion hooks.
     */
    public function getStickers(Request $request)
    {
        $owner = $this->resolveOwner();
        $result = app(\App\Services\CrmStickerLibrary::class)->syncAndList($owner);
        // Best-effort on-demand pull of the REAL phone-side sticker
        // collection (SEND_RECENT_STICKER_BOOTSTRAP). Throttled — the answer
        // streams back via whatsapp/stickers-sync within seconds and lands
        // as favorites in the library.
        $result['syncing'] = $this->maybePullStickerBootstrap($owner, false);
        return response()->json($result);
    }

    /** Manual «sync my WhatsApp stickers» — the pull the user can force. */
    public function syncStickers(Request $request)
    {
        $owner = $this->resolveOwner();
        $fired = $this->maybePullStickerBootstrap($owner, true);
        return response()->json([
            'success' => $fired,
            'syncing' => $fired,
            'message' => $fired
                ? 'جاري سحب ملصقاتك من الواتساب…'
                : 'الجهاز غير متصل — افتح الواتساب على الموبايل وحاول تاني',
        ], $fired ? 200 : 409);
    }

    /**
     * Fire SEND_RECENT_STICKER_BOOTSTRAP at the primary phone through the
     * engine. Auto calls are throttled to one per 30 minutes per owner —
     * manual calls bypass the throttle. Returns true when a pull is now
     * in flight.
     */
    private function maybePullStickerBootstrap(\App\Models\User $owner, bool $force): bool
    {
        $key = "sticker_bootstrap_pull_{$owner->id}";
        if (!$force && \Illuminate\Support\Facades\Cache::get($key)) {
            return false;
        }
        $session = WhatsAppSession::where('user_id', $owner->id)
            ->where('status', 'connected')
            ->latest('id')
            ->first();
        if (!$session) {
            return false;
        }
        $token = $session->session_token ?: (string) $session->id;
        try {
            $res = $this->engineClient()->timeout(8)
                ->post("{$this->engineUrl}/internal/stickers/sync", ['sessionId' => $token]);
            if ((bool) ($res->json('success') ?? false)) {
                \Illuminate\Support\Facades\Cache::put($key, 1, now()->addMinutes(30));
                return true;
            }
        } catch (\Throwable $ignored) {}
        return false;
    }

    /** «حفظ في الملصقات» from a chat bubble — pin the message's sticker. */
    public function favoriteSticker(Request $request)
    {
        $request->validate(['message_id' => 'required|integer']);
        $owner = $this->resolveOwner();
        $sticker = app(\App\Services\CrmStickerLibrary::class)
            ->favoriteFromMessage($owner, (int) $request->message_id);
        if (!$sticker) {
            return response()->json(['success' => false, 'message' => 'الملصق غير متاح'], 404);
        }
        return response()->json(['success' => true, 'sticker' => $sticker]);
    }

    public function deleteSticker(Request $request, int $id)
    {
        $owner = $this->resolveOwner();
        $deleted = \App\Models\CrmSticker::where('owner_id', $owner->id)->where('id', $id)->delete();
        return response()->json(['success' => (bool) $deleted]);
    }

    public function getMediaLibrary(Request $request)
    {
        $user = $request->user();
        $allowed = $this->getAllowedSessionIds($user);

        $kind = (string) $request->input('kind', 'media');
        $limit = min(150, max(1, (int) $request->input('limit', 60)));

        $query = WhatsAppMessage::query()
            ->whereNotNull('conversation_id')
            ->whereNull('crm_hidden_at')
            ->with([
                'sentBy:id,name',
                'conversation:id,session_id,user_id,contact_jid,contact_name,contact_username,contact_phone,contact_avatar,assigned_agent_id,last_message_at,unread_count,archived_at,is_pinned',
            ])
            ->whereHas('conversation', function ($c) use ($allowed, $user) {
                $c->whereIn('session_id', $allowed);
                $this->applyAgentVisibility($c, $user);
            });

        if ($kind === 'docs') {
            // Files + audio — matches the app's isDocMessage/isAudioMessage
            // split: documents, voice notes and shared audio files.
            $query->whereIn('message_type', ['document', 'audio', 'voice', 'ptt']);
        } elseif ($kind === 'links') {
            $query->where(function ($w) {
                $w->where('message', 'like', '%http://%')
                  ->orWhere('message', 'like', '%https://%')
                  ->orWhere('media_caption', 'like', '%http%');
            });
        } else {
            $kind = 'media';
            $query->whereIn('message_type', ['image', 'video', 'sticker']);
        }

        if ($request->filled('before_id')) {
            $anchor = WhatsAppMessage::find((int) $request->before_id);
            if ($anchor && $anchor->timestamp) {
                $query->where(function ($w) use ($anchor) {
                    $w->where('timestamp', '<', $anchor->timestamp)
                      ->orWhere(function ($w2) use ($anchor) {
                          $w2->where('timestamp', '=', $anchor->timestamp)
                             ->where('id', '<', $anchor->id);
                      });
                });
            } else {
                $query->where('id', '<', (int) $request->before_id);
            }
        }

        $rows = $query->orderBy('timestamp', 'desc')->orderBy('id', 'desc')
            ->limit($limit + 1)
            ->get();
        $hasMore = $rows->count() > $limit;
        $messages = $rows->take($limit)->values();

        // Group sender labels — same contact-book/pushname resolution the
        // room itself applies, run per group conversation found in the page.
        $messages->groupBy('conversation_id')->each(function ($groupRows, $convId) {
            $conv = $groupRows->first()?->conversation;
            if ($conv && str_contains((string) $conv->contact_jid, '@g.us')) {
                $this->labelGroupSenders($conv, $groupRows);
            }
        });

        $items = $messages->map(function ($m) {
            $conv = $m->conversation;
            return [
                'id' => $m->id,
                'message_id' => $m->message_id,
                'conversation_id' => $m->conversation_id,
                'message' => $m->message,
                'message_type' => $m->message_type,
                'media_url' => $m->media_url,
                'media_mime_type' => $m->media_mime_type,
                'media_size' => $m->media_size,
                'media_meta' => $m->media_meta,
                'media_caption' => $m->media_caption,
                'direction' => $m->direction,
                'sender_name' => $m->sender_name,
                'sender_phone' => $m->sender_phone ?? null,
                'status' => $m->status,
                'is_forwarded' => (bool) $m->is_forwarded,
                'revoked_at' => $m->revoked_at,
                'timestamp' => $m->timestamp,
                'sent_by' => $m->sentBy ? [
                    'id' => $m->sentBy->id,
                    'name' => $m->sentBy->name,
                ] : null,
                'conversation' => $conv ? [
                    'id' => $conv->id,
                    'session_id' => $conv->session_id,
                    'contact_jid' => $conv->contact_jid,
                    'contact_name' => $conv->contact_name,
                    'contact_username' => $conv->contact_username,
                    'contact_phone' => $conv->contact_phone,
                    'contact_avatar' => $conv->contact_avatar,
                    'is_group' => $this->isGroupConv($conv),
                    'assigned_agent_id' => $conv->assigned_agent_id,
                    'unread_count' => $conv->unread_count,
                    'archived_at' => $conv->archived_at,
                    'is_pinned' => $conv->is_pinned,
                ] : null,
            ];
        })->values();

        return response()->json([
            'success' => true,
            'items' => $items,
            'has_more' => $hasMore,
        ]);
    }

    /**
     * WhatsApp-style global message search: find messages by body, media
     * caption or file name across every session the caller can see, newest
     * first. Ordered by id DESC so MySQL stops scanning after `limit` hits.
     */
    public function searchMessages(Request $request)
    {
        $user = $request->user();
        $allowed = $this->getAllowedSessionIds($user);
        $q = trim((string) $request->query('q', ''));
        if ($q === '') {
            return response()->json(['success' => true, 'messages' => []]);
        }
        $q = mb_substr($q, 0, 120);

        $convFilter = (int) $request->query('conversation_id', 0);
        $messages = WhatsAppMessage::query()
            ->whereNull('revoked_at')
            ->whereNull('crm_hidden_at')
            ->when($convFilter > 0, fn ($w) => $w->where('conversation_id', $convFilter))
            ->where(function ($w) use ($q) {
                $w->where('message', 'like', "%{$q}%")
                  ->orWhere('media_caption', 'like', "%{$q}%")
                  ->orWhere('media_meta->fileName', 'like', "%{$q}%");
            })
            // Message-body hits inside a colleague's chat must not leak the
            // thread back to the rest of the team.
            ->whereHas('conversation', function ($c) use ($allowed, $user) {
                $c->whereIn('session_id', $allowed);
                $this->applyAgentVisibility($c, $user);
            })
            ->with([
                'conversation:id,session_id,user_id,contact_jid,contact_name,contact_username,contact_phone,contact_avatar,assigned_agent_id,last_message_at,unread_count,archived_at,is_pinned',
            ])
            ->orderBy('id', 'desc')
            ->limit(60)
            ->get();

        $items = $messages->map(function ($m) {
            $conv = $m->conversation;
            return [
                'id' => $m->id,
                'message_id' => $m->message_id,
                'conversation_id' => $m->conversation_id,
                'message' => $m->message,
                'message_type' => $m->message_type,
                'media_url' => $m->media_url,
                'media_mime_type' => $m->media_mime_type,
                'media_size' => $m->media_size,
                'media_meta' => $m->media_meta,
                'media_caption' => $m->media_caption,
                'direction' => $m->direction,
                'sender_name' => $m->sender_name,
                'timestamp' => $m->timestamp,
                'conversation' => $conv ? [
                    'id' => $conv->id,
                    'contact_jid' => $conv->contact_jid,
                    'contact_name' => $conv->contact_name,
                    'contact_username' => $conv->contact_username,
                    'contact_phone' => $conv->contact_phone,
                    'contact_avatar' => $conv->contact_avatar,
                    'is_group' => $this->isGroupConv($conv),
                    'assigned_agent_id' => $conv->assigned_agent_id,
                    'session_id' => $conv->session_id,
                    'last_message_at' => $conv->last_message_at,
                    'unread_count' => $conv->unread_count,
                    'archived_at' => $conv->archived_at,
                    'is_pinned' => $conv->is_pinned,
                ] : null,
            ];
        })->values();

        return response()->json(['success' => true, 'messages' => $items]);
    }

    /** Every starred message in a conversation, oldest-first. */
    public function getStarredMessages(Request $request, $conversationId)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::where('id', $conversationId)
            ->whereIn('session_id', $allowed)->firstOrFail();
        if (CrmConversationPrivacy::isClearedInactive($conv)) {
            return response()->json(['success' => false, 'message' => 'تم حذف هذه المحادثة من التطبيق'], 404);
        }
        if ($locker = $this->conversationLocker($conv, $request->user())) {
            return $this->lockedResponse($locker);
        }
        $messages = WhatsAppMessage::where('conversation_id', $conv->id)
            ->whereNull('crm_hidden_at')
            ->whereNotNull('starred_at')
            ->orderBy('starred_at', 'desc')->orderBy('id', 'desc')
            ->limit(500)->get();
        return response()->json(['success' => true, 'messages' => $messages]);
    }

    /** The agent's saved quick replies plus replies teammates shared. */
    public function getQuickReplies(Request $request)
    {
        $user = $request->user();
        // Team = the account root plus every agent under it — shared replies
        // must never leak across tenants.
        $rootId = $user->crm_role === 'agent' && $user->crm_parent_id
            ? $user->crm_parent_id
            : $user->id;
        $teamIds = User::where('id', $rootId)
            ->orWhere('crm_parent_id', $rootId)
            ->pluck('id');

        $replies = \App\Models\CrmQuickReply::with('owner:id,name')
            ->where(function ($q) use ($user, $teamIds) {
                $q->where('owner_id', $user->id)
                  ->orWhere(fn ($q2) => $q2->where('is_shared', true)
                                           ->whereIn('owner_id', $teamIds));
            })
            ->orderBy('sort_order')->orderBy('id')->get();

        $items = $replies->map(fn ($r) => [
            'id' => $r->id,
            'shortcut' => $r->shortcut,
            'body' => $r->body,
            'sort_order' => $r->sort_order,
            'is_shared' => (bool) $r->is_shared,
            'owner_id' => $r->owner_id,
            'owner_name' => $r->owner?->name,
            'mine' => $r->owner_id === $user->id,
        ])->values();

        return response()->json(['success' => true, 'replies' => $items]);
    }

    public function saveQuickReply(Request $request)
    {
        $data = $request->validate([
            'id' => 'nullable|integer',
            'shortcut' => 'nullable|string|max:50',
            'body' => 'required|string|max:4000',
            'is_shared' => 'nullable|boolean',
        ]);
        $reply = !empty($data['id'])
            ? \App\Models\CrmQuickReply::where('owner_id', $request->user()->id)->findOrFail($data['id'])
            : new \App\Models\CrmQuickReply(['owner_id' => $request->user()->id]);
        $reply->fill([
            'shortcut' => $data['shortcut'] ?? null,
            'body' => $data['body'],
            // Keep the flag untouched when an older client (e.g. the web UI)
            // edits a reply without sending it.
            'is_shared' => $request->has('is_shared')
                ? $request->boolean('is_shared')
                : ($reply->is_shared ?? false),
        ]);
        $reply->save();
        return response()->json(['success' => true, 'reply' => $reply]);
    }

    public function deleteQuickReply(Request $request, $id)
    {
        \App\Models\CrmQuickReply::where('owner_id', $request->user()->id)->findOrFail($id)->delete();
        return response()->json(['success' => true]);
    }

    /**
     * Pin a message inside a chat — sends proto.pinInChatMessage through the
     * engine so the pin lands on real WhatsApp too, then stores the banner
     * state on the conversation.
     */
    public function pinMessage(Request $request, $id)
    {
        $data = $request->validate(['duration' => 'nullable|integer|min:60|max:2592000']);
        $duration = (int) ($data['duration'] ?? 604800); // 7 days default
        $allowed = $this->getAllowedSessionIds($request->user());
        $message = WhatsAppMessage::findOrFail($id);
        if ($message->crm_hidden_at) {
            return response()->json(['success' => false, 'message' => 'الرسالة غير متاحة في التطبيق'], 404);
        }
        $conv = WhatsAppConversation::where('id', $message->conversation_id)
            ->whereIn('session_id', $allowed)->firstOrFail();
        $session = WhatsAppSession::findOrFail($conv->session_id);
        $token = $session->session_token ?: (string) $session->id;

        try {
            $res = $this->engineClient()->post("{$this->engineUrl}/internal/pin", [
                'sessionId' => $token,
                'to' => $conv->contact_jid,
                'messageId' => $message->message_id,
                'fromMe' => $message->direction === 'outgoing',
                'participant' => ($message->direction === 'incoming' && str_contains((string) $conv->contact_jid, '@g.us')) ? $message->from : null,
                'action' => 'pin',
                'duration' => $duration,
            ]);
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'message' => 'WhatsApp did not confirm the pin in time — try again'], 502);
        }
        $body = $res->json() ?: [];
        if (!$res->successful() || !($body['success'] ?? false)) {
            return response()->json(['success' => false, 'message' => $body['message'] ?? $body['error'] ?? 'Engine rejected the pin'], 502);
        }

        $conv->update([
            'pinned_message_id' => $message->id,
            'pin_expires_at' => now()->addSeconds($duration),
        ]);
        return response()->json(['success' => true, 'pinned' => $this->pinnedPreview($conv->fresh())]);
    }

    public function unpinMessage(Request $request, $conversationId)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::where('id', $conversationId)
            ->whereIn('session_id', $allowed)->firstOrFail();
        $session = WhatsAppSession::findOrFail($conv->session_id);
        $token = $session->session_token ?: (string) $session->id;
        $message = $conv->pinned_message_id ? WhatsAppMessage::find($conv->pinned_message_id) : null;

        if ($message) {
            try {
                $this->engineClient()->post("{$this->engineUrl}/internal/pin", [
                    'sessionId' => $token,
                    'to' => $conv->contact_jid,
                    'messageId' => $message->message_id,
                    'fromMe' => $message->direction === 'outgoing',
                    'participant' => ($message->direction === 'incoming' && str_contains((string) $conv->contact_jid, '@g.us')) ? $message->from : null,
                    'action' => 'unpin',
                ]);
            } catch (\Throwable $e) { /* unpin locally anyway */ }
        }
        $conv->update(['pinned_message_id' => null, 'pin_expires_at' => null]);
        return response()->json(['success' => true]);
    }

    /** Banner payload for the chat header — text excerpt + jump target. */
    private function pinnedPreview(?WhatsAppConversation $conv): ?array
    {
        if (!$conv?->pinned_message_id) {
            return null;
        }
        if ($conv->pin_expires_at && $conv->pin_expires_at->isPast()) {
            $conv->update(['pinned_message_id' => null, 'pin_expires_at' => null]);
            return null;
        }
        $m = WhatsAppMessage::find($conv->pinned_message_id);
        if (!$m || $m->crm_hidden_at || (int) $m->conversation_id !== (int) $conv->id) {
            $conv->update(['pinned_message_id' => null, 'pin_expires_at' => null]);
            return null;
        }
        return [
            'id' => $m->id,
            'message_id' => $m->message_id,
            'direction' => $m->direction,
            'message_type' => $m->message_type,
            'message' => mb_substr((string) $m->message, 0, 200),
            'sender_name' => $m->sender_name,
            'expires_at' => $conv->pin_expires_at?->toIso8601String(),
        ];
    }

    /** Register/replace an Expo push token for this user (mobile app). */
    public function savePushToken(Request $request)
    {
        $data = $request->validate([
            'token' => 'required|string|max:200',
            'platform' => 'nullable|string|max:20',
            'device_name' => 'nullable|string|max:100',
            'version_code' => 'nullable|integer|min:0',
        ]);
        $user = $request->user();

        // One device token belongs to exactly one account. When a phone is
        // shared between logins the FCM token survives the switch — leaving
        // it on the old user pushes THEIR chats to this device too.
        User::where('id', '!=', $user->id)
            ->whereJsonContains('expo_push_tokens', [['token' => $data['token']]])
            ->get()
            ->each(function ($u) use ($data) {
                $u->update([
                    'expo_push_tokens' => collect($u->expo_push_tokens ?? [])
                        ->reject(fn ($t) => ($t['token'] ?? null) === $data['token'])
                        ->values()
                        ->all(),
                ]);
            });

        $tokens = collect($user->expo_push_tokens ?? [])
            ->reject(fn ($t) => ($t['token'] ?? null) === $data['token'])
            ->push([
                'token' => $data['token'],
                'platform' => $data['platform'] ?? null,
                'device_name' => $data['device_name'] ?? null,
                'version_code' => $data['version_code'] ?? null,
                'registered_at' => now()->toIso8601String(),
            ])
            ->values()
            ->all();
        $user->update(['expo_push_tokens' => $tokens]);
        return response()->json(['success' => true]);
    }

    /**
     * Remove a device push token — the app calls this on logout so a
     * signed-out install stops receiving the account's notifications.
     * No token given → wipe every device of the current user.
     */
    public function deletePushToken(Request $request)
    {
        $data = $request->validate(['token' => 'nullable|string|max:200']);
        $token = $data['token'] ?? null;

        $users = $token
            ? User::whereJsonContains('expo_push_tokens', [['token' => $token]])->get()
            : collect([$request->user()]);

        foreach ($users as $u) {
            $u->update([
                'expo_push_tokens' => collect($u->expo_push_tokens ?? [])
                    ->reject(fn ($t) => $token ? (($t['token'] ?? null) === $token) : true)
                    ->values()
                    ->all(),
            ]);
        }

        return response()->json(['success' => true]);
    }

    /**
     * WhatsApp-style link preview — fetch a URL server-side and return its
     * OpenGraph card. Cached per URL so a shared link is fetched once for
     * every agent/device. Private/reserved IPs are refused: this is a
     * reachable endpoint on an authenticated route, but the URL itself is
     * attacker-controlled, so SSRF hardening still applies.
     */
    public function linkPreview(Request $request)
    {
        $url = trim((string) $request->query('url', ''));
        if (! preg_match('#^https?://#i', $url) || strlen($url) > 2000) {
            return response()->json(['success' => false, 'message' => 'invalid url'], 422);
        }

        $host = parse_url($url, PHP_URL_HOST);
        if (! $host || ! filter_var($host, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME)) {
            return response()->json(['success' => false, 'message' => 'bad host'], 422);
        }

        // SSRF guard — resolve once and refuse private/reserved targets.
        $ips = gethostbynamel($host) ?: [];
        foreach ($ips as $ip) {
            if (! filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
                return response()->json(['success' => false, 'message' => 'forbidden host'], 422);
            }
        }
        if (empty($ips)) {
            return response()->json(['success' => false, 'message' => 'unresolvable host'], 422);
        }

        $cacheKey = 'link_preview_' . md5($url);
        $cached = Cache::get($cacheKey);
        if (is_array($cached)) {
            return response()->json(['success' => true, 'preview' => $cached]);
        }

        try {
            $resp = \Illuminate\Support\Facades\Http::timeout(8)
                ->withHeaders([
                    'User-Agent' => 'Mozilla/5.0 (compatible; WavixaBot/1.0; +https://crm.wavixa.net)',
                    'Accept' => 'text/html,application/xhtml+xml',
                ])
                ->withOptions(['allow_redirects' => ['max' => 4, 'track_redirects' => true], 'stream' => false])
                ->get($url);

            if (! $resp->successful()) {
                return response()->json(['success' => true, 'preview' => null]);
            }

            // Redirect could have landed us on a private host — re-check.
            // Guzzle's track_redirects exposes the chain via headers.
            $history = $resp->header('X-Guzzle-Redirect-History');
            $last = is_array($history) ? end($history) : null;
            $final = $last ?: $url;
            $finalHost = parse_url($final, PHP_URL_HOST);
            if ($finalHost && $finalHost !== $host) {
                foreach (gethostbynamel($finalHost) ?: [] as $ip) {
                    if (! filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
                        return response()->json(['success' => true, 'preview' => null]);
                    }
                }
            }

            $html = $resp->body();
            // Bound the parse — huge pages still only need the <head>.
            $headPos = stripos($html, '</head>');
            if ($headPos !== false) $html = substr($html, 0, $headPos + 7);
            $html = mb_substr($html, 0, 500 * 1024);

            $meta = function (string $prop) use ($html) {
                // og:title / og:description / og:image / twitter:* variants
                if (preg_match('/<meta[^>]+(?:property|name)=["\'](?:og:|twitter:)?' . preg_quote($prop, '/') . '["\'][^>]*content=["\']([^"\']*)["\']/i', $html, $m)
                    || preg_match('/<meta[^>]+content=["\']([^"\']*)["\'][^>]+(?:property|name)=["\'](?:og:|twitter:)?' . preg_quote($prop, '/') . '["\']/i', $html, $m)) {
                    return html_entity_decode(trim($m[1]), ENT_QUOTES, 'UTF-8');
                }
                return null;
            };

            $title = $meta('title');
            if (! $title && preg_match('/<title[^>]*>([^<]{1,300})<\/title>/i', $html, $m)) {
                $title = html_entity_decode(trim($m[1]), ENT_QUOTES, 'UTF-8');
            }
            $desc = $meta('description');
            $image = $meta('image') ?? $meta('image:url');
            if ($image && ! preg_match('#^https?://#i', $image)) {
                // Resolve relative og:image against the final URL.
                $base = rtrim($final, '/');
                if (str_starts_with($image, '//')) $image = 'https:' . $image;
                elseif (str_starts_with($image, '/')) {
                    $p = parse_url($final);
                    $image = ($p['scheme'] ?? 'https') . '://' . ($p['host'] ?? '') . $image;
                } else $image = null;
            }
            if ($image && strlen($image) > 1000) $image = null;

            $preview = [
                'url' => $url,
                'title' => $title ? mb_substr($title, 0, 200) : null,
                'description' => $desc ? mb_substr($desc, 0, 300) : null,
                'image' => $image,
                'domain' => $host,
            ];
            if (! $preview['title'] && ! $preview['description'] && ! $preview['image']) {
                $preview = null;
            }

            // Negative results are cached briefly — dead sites shouldn't be
            // re-fetched on every bubble render.
            Cache::put($cacheKey, $preview, $preview ? now()->addDay() : now()->addMinutes(30));
            return response()->json(['success' => true, 'preview' => $preview]);
        } catch (\Throwable $e) {
            Cache::put($cacheKey, null, now()->addMinutes(15));
            return response()->json(['success' => true, 'preview' => null]);
        }
    }

    /**
     * Only CRM owners/admins may permanently clear a chat from every CRM
     * surface while preserving the database rows. Agents are always excluded.
     * crm@crm.com is the seeded CRM owner account.
     */
    private function canPermanentlyClearConversations(User $user): bool
    {
        return CrmConversationPrivacy::canPermanentlyClear($user);
    }

    /** IDs that need an offline device's local cache purged on next sync. */
    private function inactiveClearedConversationIds(array $allowedSessionIds, int $ownerId)
    {
        return WhatsAppConversation::where('user_id', $ownerId)
            ->whereNotNull('cleared_at')
            ->where(function ($q) {
                $q->whereNull('last_message_at')
                  ->orWhereColumn('last_message_at', '<', 'cleared_before');
            })
            ->where(function ($q) use ($allowedSessionIds, $ownerId) {
                if ($allowedSessionIds) {
                    $q->whereIn('session_id', $allowedSessionIds)
                      ->orWhere(fn ($orphan) => $orphan
                          ->whereNull('session_id')
                          ->where('user_id', $ownerId));
                } else {
                    $q->whereNull('session_id')->where('user_id', $ownerId);
                }
            })
            ->pluck('id')
            ->map(fn ($id) => (int) $id)
            ->values();
    }

    /**
     * Expand the selected rows to every same-account representation of the
     * same contact: PN/LID twins, re-paired sessions of the same device
     * number, and same-number orphans waiting for adoption. Without this a
     * hidden chat could survive through its duplicate row.
     */
    private function expandPermanentClearSet($baseConvs, User $owner)
    {
        $expanded = collect();

        foreach ($baseConvs as $conv) {
            $sessionPhone = preg_replace('/\D/', '', (string) ($conv->session?->phone_number ?? ''));
            $sessionIds = array_filter([$conv->session_id]);
            if ($sessionPhone) {
                $sessionIds = array_merge(
                    $sessionIds,
                    WhatsAppSession::where('user_id', $owner->id)
                        ->whereRaw("REGEXP_REPLACE(COALESCE(phone_number,''), '[^0-9]', '') = ?", [$sessionPhone])
                        ->pluck('id')
                        ->all()
                );
            }
            $sessionIds = array_values(array_unique(array_filter(array_map('intval', $sessionIds))));

            $jid = preg_replace('/:\d+@/', '@', (string) $conv->contact_jid);
            $isGroup = str_ends_with($jid, '@g.us');
            $jids = array_filter([$jid]);
            $phones = array_filter([preg_replace('/\D/', '', (string) $conv->contact_phone)]);

            if (!$isGroup && $jid) {
                if (str_ends_with($jid, '@lid')) {
                    $alias = DB::table('whatsapp_lid_mappings')->where('lid', $jid)->value('pn');
                    if ($alias) $jids[] = $alias;
                } elseif (str_ends_with($jid, '@s.whatsapp.net')) {
                    $alias = DB::table('whatsapp_lid_mappings')->where('pn', $jid)->value('lid');
                    if ($alias) $jids[] = $alias;
                }
                foreach ($jids as $j) {
                    if (!str_ends_with((string) $j, '@s.whatsapp.net')) {
                        continue;
                    }
                    $digits = preg_replace('/\D/', '', explode('@', (string) $j)[0]);
                    if ($digits) $phones[] = $digits;
                }
                $phones = array_values(array_unique(array_filter($phones)));
                foreach ($phones as $phone) {
                    // Historic rows exist in both forms even before a LID
                    // mapping is known; matching both is what keeps a twin
                    // from resurrecting the cleared thread.
                    $jids[] = $phone . '@s.whatsapp.net';
                    $jids[] = $phone . '@lid';
                }
            }
            $jids = array_values(array_unique(array_filter($jids)));
            $phones = array_values(array_unique(array_filter($phones)));

            $matches = WhatsAppConversation::where('user_id', $owner->id)
                ->where(function ($scope) use ($sessionIds, $sessionPhone) {
                    $scope->whereIn('session_id', $sessionIds);
                    if ($sessionPhone) {
                        $scope->orWhere(function ($orphan) use ($sessionPhone) {
                            $orphan->whereNull('session_id')
                                ->where(function ($device) use ($sessionPhone) {
                                    $device->whereNull('archived_device_phone')
                                        ->orWhere('archived_device_phone', $sessionPhone);
                                });
                        });
                    }
                })
                ->where(function ($identity) use ($isGroup, $jid, $jids, $phones) {
                    if ($isGroup) {
                        $identity->where('contact_jid', $jid);
                        return;
                    }
                    if ($jids) {
                        $identity->whereIn('contact_jid', $jids);
                    }
                    if ($phones) {
                        $identity->{$jids ? 'orWhereIn' : 'whereIn'}('contact_phone', $phones);
                    }
                    if (!$jids && !$phones) {
                        $identity->whereRaw('1 = 0');
                    }
                })
                ->get();

            $expanded = $expanded->merge($matches);
        }

        return $expanded->unique('id')->values();
    }

    /**
     * Team-wide permanent in-app deletion. This intentionally does NOT delete
     * whatsapp_conversations / whatsapp_messages rows: it writes a clear
     * watermark on the thread and marks every pre-watermark message hidden.
     * New traffic after the watermark starts a fresh visible chat.
     */
    public function permanentlyDeleteConversations(Request $request)
    {
        $data = $request->validate([
            'conversation_ids' => 'required|array|min:1|max:100',
            'conversation_ids.*' => 'integer|min:1',
        ]);

        /** @var User $user */
        $user = $request->user();
        if (!$this->canPermanentlyClearConversations($user)) {
            return response()->json([
                'success' => false,
                'message' => 'حذف المحادثات نهائيًا متاح للأدمن فقط',
            ], 403);
        }

        $owner = $this->resolveOwnerFor($user);
        $allowed = $this->getAllowedSessionIds($user);
        $ids = array_values(array_unique(array_map('intval', $data['conversation_ids'])));
        $base = WhatsAppConversation::with('session:id,phone_number')
            ->whereIn('id', $ids)
            ->whereIn('session_id', $allowed)
            ->get();
        if ($base->count() !== count($ids)) {
            return response()->json(['success' => false, 'message' => 'المحادثة غير موجودة'], 404);
        }

        $conversations = $this->expandPermanentClearSet($base, $owner);
        $conversationIds = $conversations->pluck('id')->map(fn ($id) => (int) $id)->values()->all();
        if (!$conversationIds) {
            return response()->json(['success' => false, 'message' => 'المحادثة غير موجودة'], 404);
        }

        $maxExistingId = (int) (WhatsAppMessage::whereIn('conversation_id', $conversationIds)->max('id') ?? 0);
        $now = now();
        // WhatsApp timestamps are second-resolution. The cutoff is the next
        // whole second, so rows already present cannot share it, while a
        // genuinely new message can cross it almost immediately. A live
        // customer message in the clear's same second is promoted explicitly
        // by messageReceived; history-sync replays remain hidden.
        $cutoff = $now->copy()->addSecond()->setMicrosecond(0);
        $hiddenMessages = 0;

        DB::transaction(function () use ($conversationIds, $now, $cutoff, $maxExistingId, $user, &$hiddenMessages) {
            $hiddenMessages = WhatsAppMessage::whereIn('conversation_id', $conversationIds)
                ->whereNull('crm_hidden_at')
                ->where(function ($q) use ($maxExistingId, $now, $cutoff) {
                    $q->where('id', '<=', $maxExistingId)
                      ->orWhere('created_at', '<=', $now);
                })
                ->update(['crm_hidden_at' => $now]);

            WhatsAppConversation::whereIn('id', $conversationIds)->update([
                'cleared_at' => $now,
                'cleared_before' => $cutoff,
                'cleared_by' => $user->id,
                'last_message_at' => null,
                'last_message' => null,
                // These two columns are NOT NULL in production; keep their
                // schema defaults while clearing the visible preview.
                'last_message_type' => 'text',
                'last_message_direction' => 'incoming',
                'last_message_status' => null,
                'unread_count' => 0,
                // Fresh traffic must resurface as a NEW working chat, not as
                // a pinned/archived/completed/claimed artifact of the thread
                // the admin just removed. These are state resets, not row
                // deletion — the underlying conversation/message data stays.
                'archived_at' => null,
                'resolved_at' => null,
                'resolved_by' => null,
                'assigned_agent_id' => null,
                'assigned_at' => null,
                'transferred_by' => null,
                'transferred_at' => null,
                'is_pinned' => false,
                'pinned_at' => null,
                'pinned_message_id' => null,
                'pin_expires_at' => null,
                'snoozed_until' => null,
                'snoozed_by' => null,
                'updated_at' => $now,
            ]);

            // Preserve note/schedule rows. Old notes are logically hidden and
            // pending sends are canceled so they cannot revive the cleared
            // chat or send after the admin removes it.
            if (\Schema::hasTable('crm_conversation_notes')) {
                DB::table('crm_conversation_notes')
                    ->whereIn('conversation_id', $conversationIds)
                    ->whereNull('crm_hidden_at')
                    ->update(['crm_hidden_at' => $now]);
            }
            if (\Schema::hasTable('crm_scheduled_messages')) {
                DB::table('crm_scheduled_messages')
                    ->whereIn('conversation_id', $conversationIds)
                    ->where('status', 'pending')
                    ->update(['status' => 'canceled', 'updated_at' => $now]);
            }
        });

        $this->audit('conversation.permanent_delete', [
            'conversation_ids' => $conversationIds,
            'selected_ids' => $ids,
            'conversation_count' => count($conversationIds),
            'hidden_messages' => $hiddenMessages,
        ], $conversationIds[0] ?? null, $conversations->first()?->session_id);

        try {
            event(new \App\Events\CrmRealtimeEvent($owner->id, 'conversation.cleared', [
                'conversation_ids' => $conversationIds,
                'cleared_at' => $now->toIso8601String(),
                'cleared_before' => $cutoff->toIso8601String(),
            ]));
        } catch (\Throwable $e) {
            Log::debug('CRM broadcast (conversation.cleared) failed: ' . $e->getMessage());
        }

        return response()->json([
            'success' => true,
            'conversation_ids' => $conversationIds,
            'conversation_count' => count($conversationIds),
            'hidden_messages' => $hiddenMessages,
            'message' => 'تم حذف المحادثة من التطبيق مع الاحتفاظ بالبيانات في قاعدة البيانات',
        ]);
    }

    /** Local archive flag — the WhatsApp-side patch rides app-state, synced
     *  back through whatsapp/chat-archived when it lands from any device. */
    public function archiveConversation(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::where('id', $id)->whereIn('session_id', $allowed)->firstOrFail();
        $conv->update(['archived_at' => $request->boolean('archived', true) ? now() : null]);
        return response()->json(['success' => true, 'archived' => (bool) $conv->archived_at]);
    }

    /** Toggle a conversation pin — local flag; the WhatsApp-side pin syncs
     *  in through whatsapp/chat-pinned when it lands from any device. */
    public function pinConversation(Request $request, $id)
    {
        $allowed = $this->getAllowedSessionIds($request->user());
        $conv = WhatsAppConversation::where('id', $id)->whereIn('session_id', $allowed)->firstOrFail();
        $pinned = $request->boolean('pinned', true);
        // pinned_at anchors the chat's slot inside the pinned block — the
        // list orders pins by it so fresh messages can't reshuffle them.
        $conv->update(['is_pinned' => $pinned, 'pinned_at' => $pinned ? now() : null]);
        return response()->json(['success' => true, 'pinned' => (bool) $conv->is_pinned, 'pinned_at' => $conv->pinned_at]);
    }

    // ------------------------------------------------------------------
    // WhatsApp number registration (hosted primary device) — thin proxies to
    // the engine's /internal/register/* endpoints. The mobile app performs
    // the TEE attestation between prepare and send phases.
    // ------------------------------------------------------------------

    private function waRegisterProxy(Request $request, string $path, array $fields)
    {
        $payload = [];
        foreach ($fields as $f) {
            if ($request->has($f)) {
                $payload[$f] = $request->input($f);
            }
        }
        try {
            $res = $this->engineClient()->timeout(45)->post("{$this->engineUrl}/internal/register/{$path}", $payload);
            return response()->json($res->json() ?? ['success' => false, 'message' => 'empty engine response'], $res->status());
        } catch (\Throwable $e) {
            return response()->json(['success' => false, 'message' => $e->getMessage()], 502);
        }
    }

    public function waRegisterCheck(Request $request)
    {
        $request->validate(['phone' => 'required|string']);
        return $this->waRegisterProxy($request, 'check', ['phone']);
    }

    public function waRegisterPrepareCode(Request $request)
    {
        $request->validate(['sessionId' => 'required|string', 'phone' => 'required|string']);
        return $this->waRegisterProxy($request, 'prepare-code', ['sessionId', 'phone', 'method', 'mcc', 'mnc']);
    }

    public function waRegisterRequestCode(Request $request)
    {
        $request->validate(['sessionId' => 'required|string']);
        return $this->waRegisterProxy($request, 'request-code', ['sessionId', 'authorization', 'h']);
    }

    public function waRegisterPrepareRegister(Request $request)
    {
        $request->validate(['sessionId' => 'required|string', 'code' => 'required|string']);
        return $this->waRegisterProxy($request, 'prepare-register', ['sessionId', 'code']);
    }

    public function waRegisterSubmitCode(Request $request)
    {
        $request->validate(['sessionId' => 'required|string', 'code' => 'required|string']);
        return $this->waRegisterProxy($request, 'submit-code', ['sessionId', 'code', 'authorization', 'h', 'pushName']);
    }
}
