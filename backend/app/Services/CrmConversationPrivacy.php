<?php

namespace App\Services;

use App\Models\WhatsAppConversation;
use App\Models\User;
use Carbon\CarbonInterface;
use Illuminate\Support\Carbon;

/**
 * Team-wide "delete chat from the app" visibility rules.
 *
 * Nothing is physically deleted: the conversation keeps a clear watermark and
 * every pre-watermark message carries crm_hidden_at. A chat stays invisible
 * until genuinely new traffic crosses the watermark; old history replays stay
 * hidden forever while new messages start a fresh visible thread.
 */
class CrmConversationPrivacy
{
    public static function canPermanentlyClear(User $user): bool
    {
        // crm@crm.com is seeded as the CRM owner; platform admins share the
        // same elevated CRM privileges. Agents are always excluded.
        return in_array($user->crm_role, ['owner', 'admin'], true);
    }

    public static function isClearedInactive(WhatsAppConversation $conversation): bool
    {
        if (!$conversation->cleared_at || !$conversation->cleared_before) {
            return false;
        }
        if (!$conversation->last_message_at) {
            return true;
        }
        return self::asCarbon($conversation->last_message_at)
            ->lt(self::asCarbon($conversation->cleared_before));
    }

    /** Hide cleared conversations until visible post-watermark traffic exists. */
    public static function applyVisibleConversationScope($query): void
    {
        $query->where(function ($q) {
            $q->whereNull('cleared_at')
              ->orWhereColumn('last_message_at', '>=', 'cleared_before');
        });
    }

    /**
     * True when a message timestamp belongs to the pre-clear history. Rows
     * created before the exact delete instant are hidden even when their
     * wire timestamp is missing or skewed; history replays are judged by
     * their original WhatsApp timestamp against the second-aligned cutoff.
     */
    public static function messageHiddenByClear(
        WhatsAppConversation $conversation,
        mixed $timestamp = null,
        mixed $createdAt = null,
    ): bool {
        if (!$conversation->cleared_at || !$conversation->cleared_before) {
            return false;
        }
        $clearedAt = self::asCarbon($conversation->cleared_at);
        if ($createdAt && self::asCarbon($createdAt)->lte($clearedAt)) {
            return true;
        }
        if (!$timestamp) {
            return false;
        }
        return self::asCarbon($timestamp)->lt(self::asCarbon($conversation->cleared_before));
    }

    /** Strip the derived preview of an inactive cleared thread from API payloads. */
    public static function sanitizedConversationPayload(WhatsAppConversation $conversation): WhatsAppConversation
    {
        if (!self::isClearedInactive($conversation)) {
            return $conversation;
        }
        $copy = clone $conversation;
        $copy->last_message = null;
        $copy->last_message_type = null;
        $copy->last_message_direction = null;
        $copy->last_message_status = null;
        $copy->unread_count = 0;
        return $copy;
    }

    private static function asCarbon(mixed $value): CarbonInterface
    {
        return $value instanceof CarbonInterface ? $value : Carbon::parse($value);
    }
}
