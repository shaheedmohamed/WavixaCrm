<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\SellerBotCoachMessage;
use App\Models\SellerBotKnowledge;
use App\Models\SellerBotLog;
use App\Models\SellerBotOrder;
use App\Models\SellerBotSetting;
use App\Models\User;
use App\Models\WhatsAppSession;
use App\Services\SellerBot\SellerBotService;
use App\Services\SellerBot\SellerStoreClientFactory;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

class CrmSellerBotController extends Controller
{
    private function owner(): User
    {
        /** @var User $user */
        $user = Auth::user();
        if ($user->crm_role === 'agent' && $user->crm_parent_id) {
            $parent = User::find($user->crm_parent_id);
            if ($parent) {
                return $parent;
            }
        }
        return $user;
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------

    public function getSettings()
    {
        $owner = $this->owner();

        $settings = SellerBotSetting::where('user_id', $owner->id)
            ->orderBy('id')
            ->get()
            ->map(fn ($s) => $this->settingsPayload($s))
            ->values();

        $sessions = WhatsAppSession::where('user_id', $owner->id)
            ->orderByDesc('last_activity_at')
            ->get(['id', 'phone_number', 'device_name', 'status', 'last_activity_at'])
            ->map(fn ($s) => [
                'id' => $s->id,
                'phone_number' => $s->phone_number,
                'device_name' => $s->device_name,
                'status' => $s->status,
            ])
            ->values();

        return response()->json([
            'success' => true,
            'settings' => $settings,
            'sessions' => $sessions,
        ]);
    }

    public function saveSettings(Request $request)
    {
        $data = $request->validate([
            'session_id' => 'required|integer',
            'is_enabled' => 'nullable|boolean',
            'ai_model' => 'nullable|string|max:120',
            'persona' => 'nullable|string|max:8000',
            'store_base_url' => 'nullable|url|max:255',
            'store_api_key' => 'nullable|string|max:255',
            'store_slug' => 'nullable|string|max:60',
            'store_products_path' => 'nullable|string|max:255',
            'store_order_path' => 'nullable|string|max:255',
            'store_quote_path' => 'nullable|string|max:255',
            'store_auth_mode' => 'nullable|in:bearer,header,query',
            'currency' => 'nullable|string|max:30',
            'required_fields' => 'nullable|array',
            'required_fields.*' => 'in:name,phone,address,notes',
            'context_limit' => 'nullable|integer|min:4|max:60',
            'human_pause_minutes' => 'nullable|integer|min:0|max:1440',
            'guard_exempt_phones' => 'nullable|array',
            'guard_exempt_phones.*' => 'string|max:30',
            'owner_notify_phone' => 'nullable|string|max:30',
        ]);

        $owner = $this->owner();
        $session = WhatsAppSession::where('user_id', $owner->id)->findOrFail($data['session_id']);

        $settings = SellerBotSetting::firstOrNew([
            'user_id' => $owner->id,
            'session_id' => $session->id,
        ]);

        // An empty api key means "keep the stored one" — the settings
        // endpoint never echoes the secret back to the client.
        if (array_key_exists('store_api_key', $data) && $data['store_api_key'] === '') {
            unset($data['store_api_key']);
        }

        $settings->fill($data);
        $settings->save();

        return response()->json([
            'success' => true,
            'settings' => $this->settingsPayload($settings->fresh()),
        ]);
    }

    public function testStore(Request $request, SellerStoreClientFactory $stores)
    {
        $owner = $this->owner();
        $settings = SellerBotSetting::where('user_id', $owner->id)
            ->when($request->input('session_id'), fn ($q, $sid) => $q->where('session_id', $sid))
            ->orderByDesc('id')
            ->first();
        if (!$settings) {
            return response()->json(['success' => false, 'ok' => false, 'message' => 'اضبط إعدادات البياع الأول'], 404);
        }

        return response()->json($stores->for($settings)->testConnection());
    }

    // ------------------------------------------------------------------
    // Knowledge base
    // ------------------------------------------------------------------

    public function listKnowledge()
    {
        $owner = $this->owner();
        $items = SellerBotKnowledge::where('user_id', $owner->id)
            ->orderByDesc('updated_at')
            ->paginate(50);

        return response()->json(['success' => true, 'items' => $items]);
    }

    public function saveKnowledge(Request $request)
    {
        $data = $request->validate([
            'id' => 'nullable|integer',
            'kind' => 'nullable|in:' . implode(',', SellerBotKnowledge::KINDS),
            'title' => 'required|string|max:190',
            'content' => 'required|string|max:8000',
            'is_enabled' => 'nullable|boolean',
        ]);

        $owner = $this->owner();

        if (!empty($data['id'])) {
            $item = SellerBotKnowledge::where('user_id', $owner->id)->findOrFail($data['id']);
            $item->update([
                'kind' => $data['kind'] ?? $item->kind,
                'title' => $data['title'],
                'content' => $data['content'],
                'is_enabled' => $data['is_enabled'] ?? $item->is_enabled,
                'source' => 'manual',
            ]);
        } else {
            $item = SellerBotKnowledge::create([
                'user_id' => $owner->id,
                'kind' => $data['kind'] ?? 'fact',
                'title' => $data['title'],
                'content' => $data['content'],
                'is_enabled' => $data['is_enabled'] ?? true,
                'source' => 'manual',
            ]);
        }

        return response()->json(['success' => true, 'item' => $item]);
    }

    public function deleteKnowledge(int $id)
    {
        $owner = $this->owner();
        SellerBotKnowledge::where('user_id', $owner->id)->where('id', $id)->delete();
        return response()->json(['success' => true]);
    }

    // ------------------------------------------------------------------
    // Coach chat — owner teaches the bot
    // ------------------------------------------------------------------

    public function coachHistory()
    {
        $owner = $this->owner();
        $messages = SellerBotCoachMessage::where('user_id', $owner->id)
            ->orderByDesc('id')
            ->limit(100)
            ->get(['id', 'role', 'content', 'learned', 'created_at'])
            ->reverse()
            ->values();

        return response()->json(['success' => true, 'messages' => $messages]);
    }

    public function coachSend(Request $request, SellerBotService $bot)
    {
        $data = $request->validate(['message' => 'required|string|max:4000']);
        $owner = $this->owner();

        $result = $bot->coach($owner, $data['message']);

        return response()->json([
            'success' => true,
            'reply' => $result['reply'],
            'learned' => $result['learned'],
        ]);
    }

    // ------------------------------------------------------------------
    // Orders + logs
    // ------------------------------------------------------------------

    public function listOrders(Request $request)
    {
        $owner = $this->owner();
        $query = SellerBotOrder::where('user_id', $owner->id)->orderByDesc('id');
        if ($request->filled('status')) {
            $query->where('status', $request->status);
        }
        return response()->json(['success' => true, 'orders' => $query->paginate(40)]);
    }

    public function updateOrder(Request $request, int $id)
    {
        $data = $request->validate([
            'status' => 'required|in:pending_confirmation,confirmed,submitted,submit_failed,cancelled',
            'cancel_reason' => 'nullable|string|max:500',
        ]);

        $owner = $this->owner();
        $order = SellerBotOrder::where('user_id', $owner->id)->findOrFail($id);
        $order->update(array_filter([
            'status' => $data['status'],
            'cancel_reason' => $data['cancel_reason'] ?? null,
            'confirmed_at' => in_array($data['status'], ['confirmed', 'submitted'], true) ? ($order->confirmed_at ?? now()) : null,
            'cancelled_at' => $data['status'] === 'cancelled' ? now() : null,
        ], fn ($v) => $v !== null));

        return response()->json(['success' => true, 'order' => $order]);
    }

    public function listLogs(Request $request)
    {
        $owner = $this->owner();
        $logs = SellerBotLog::where('user_id', $owner->id)
            ->orderByDesc('id')
            ->limit((int) $request->input('limit', 100))
            ->get();

        return response()->json(['success' => true, 'logs' => $logs]);
    }

    private function settingsPayload(SellerBotSetting $s): array
    {
        return [
            'id' => $s->id,
            'session_id' => $s->session_id,
            'is_enabled' => $s->is_enabled,
            'ai_model' => $s->ai_model,
            'persona' => $s->persona,
            'store_base_url' => $s->store_base_url,
            'store_api_key_set' => !empty($s->store_api_key),
            'store_slug' => $s->store_slug,
            'store_products_path' => $s->store_products_path,
            'store_order_path' => $s->store_order_path,
            'store_quote_path' => $s->store_quote_path ?? null,
            'store_auth_mode' => $s->store_auth_mode,
            'currency' => $s->currency,
            'required_fields' => $s->requiredFields(),
            'context_limit' => $s->context_limit,
            'human_pause_minutes' => $s->human_pause_minutes,
            'guard_exempt_phones' => $s->guard_exempt_phones,
            'owner_notify_phone' => $s->owner_notify_phone,
        ];
    }
}
