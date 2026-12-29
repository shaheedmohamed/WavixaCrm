<?php

namespace App\Services;

use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Unifies WhatsApp contact identities that surface under multiple JIDs —
 * a phone-number JID (2010..@s.whatsapp.net), a LID (4014..@lid), or
 * device-suffixed variants — into a single CRM conversation.
 */
class WhatsAppLidResolver
{
    /**
     * SQL matching stored WhatsApp CDN avatar URLs whose signature expired.
     * pps.whatsapp.net links carry `oe=<hex unix-ts>` — past that second the
     * URL answers 403 and the avatar renders blank forever unless re-fetched.
     */
    public const EXPIRED_AVATAR_SQL =
        "contact_avatar LIKE '%oe=%' AND CAST(CONV(SUBSTRING_INDEX(SUBSTRING_INDEX(contact_avatar, 'oe=', -1), '&', 1), 16, 10) AS UNSIGNED) <= ?";

    /**
     * Reassign $twin's messages to $keep, prefer the better contact name,
     * fold timestamps/unread counts, then delete the duplicate row.
     */
    public function mergeConversationInto(WhatsAppConversation $keep, WhatsAppConversation $twin): void
    {
        WhatsAppMessage::where('conversation_id', $twin->id)
            ->update(['conversation_id' => $keep->id]);

        // Rows keyed by the deleted conv would orphan — re-point them at the
        // survivor. Unique-keyed tables can collide when BOTH convs already
        // hold a row for the same list/user; the twin's copy loses then.
        foreach (['crm_conversation_notes', 'crm_scheduled_messages', 'crm_alerts', 'whatsapp_auto_reply_logs'] as $table) {
            if (\Schema::hasTable($table)) {
                DB::table($table)->where('conversation_id', $twin->id)
                    ->update(['conversation_id' => $keep->id]);
            }
        }
        if (\Schema::hasTable('crm_chat_list_items')) {
            $existingLists = DB::table('crm_chat_list_items')
                ->where('conversation_id', $keep->id)->pluck('list_id')->all();
            if ($existingLists) {
                DB::table('crm_chat_list_items')
                    ->where('conversation_id', $twin->id)
                    ->whereIn('list_id', $existingLists)
                    ->delete();
            }
            DB::table('crm_chat_list_items')->where('conversation_id', $twin->id)
                ->update(['conversation_id' => $keep->id]);
        }
        if (\Schema::hasTable('crm_conversation_mutes')) {
            $existingMutes = DB::table('crm_conversation_mutes')
                ->where('conversation_id', $keep->id)->pluck('user_id')->all();
            if ($existingMutes) {
                DB::table('crm_conversation_mutes')
                    ->where('conversation_id', $twin->id)
                    ->whereIn('user_id', $existingMutes)
                    ->delete();
            }
            DB::table('crm_conversation_mutes')->where('conversation_id', $twin->id)
                ->update(['conversation_id' => $keep->id]);
        }
        if (\Schema::hasTable('crm_conversation_custom_avatars')) {
            // Same twin-collision handling as mutes — when both rows carry a
            // user's «تميّز بصورة», the survivor's pick wins.
            $existingAvatars = DB::table('crm_conversation_custom_avatars')
                ->where('conversation_id', $keep->id)->pluck('user_id')->all();
            if ($existingAvatars) {
                DB::table('crm_conversation_custom_avatars')
                    ->where('conversation_id', $twin->id)
                    ->whereIn('user_id', $existingAvatars)
                    ->delete();
            }
            DB::table('crm_conversation_custom_avatars')->where('conversation_id', $twin->id)
                ->update(['conversation_id' => $keep->id]);
        }

        $keepPlaceholder = !$keep->contact_name || preg_match('/^\+?\d+$/', (string) $keep->contact_name);
        $twinPlaceholder = !$twin->contact_name || preg_match('/^\+?\d+$/', (string) $twin->contact_name);
        if ($keepPlaceholder && !$twinPlaceholder) {
            $keep->contact_name = $twin->contact_name;
        }

        if (!$keep->contact_username && $twin->contact_username) {
            $keep->contact_username = $twin->contact_username;
        }

        if (
            $twin->last_message_at
            && (!$keep->last_message_at || $twin->last_message_at->gt($keep->last_message_at))
        ) {
            $keep->last_message_at = $twin->last_message_at;
            $keep->last_message = $twin->last_message;
            $keep->last_message_type = $twin->last_message_type;
            $keep->last_message_direction = $twin->last_message_direction;
            $keep->last_message_status = $twin->last_message_status;
        }

        // CRM state lives on the ROW, not the contact — the survivor must
        // inherit everything the twin held or a merge silently unpins,
        // unassigns, unarchives the chat it replaced (the "التثبيت بيتفك"
        // bug: the pinned row was the deleted twin).
        if ($twin->is_pinned) {
            $keep->is_pinned = true;
            // Inherit the twin's pin time so the merged row keeps the slot
            // the deleted twin held in the pinned block.
            $keep->pinned_at ??= $twin->pinned_at;
        }
        $keep->archived_at ??= $twin->archived_at;
        $keep->pinned_message_id ??= $twin->pinned_message_id;
        $keep->pin_expires_at ??= $twin->pin_expires_at;
        $keep->contact_avatar ??= $twin->contact_avatar;
        $keep->contact_phone ??= $twin->contact_phone;
        if (!$keep->assigned_agent_id && $twin->assigned_agent_id) {
            $keep->assigned_agent_id = $twin->assigned_agent_id;
            $keep->assigned_at = $twin->assigned_at;
            $keep->transferred_by ??= $twin->transferred_by;
            $keep->transferred_at ??= $twin->transferred_at;
        }
        if (!$keep->snoozed_until && $twin->snoozed_until) {
            $keep->snoozed_until = $twin->snoozed_until;
            $keep->snoozed_by = $twin->snoozed_by;
        }
        // Resolved state counts only when the close decision is newer than
        // the survivor's last traffic — a fresh incoming already reopened
        // $keep's row and must not get re-closed by the twin's past.
        if ($twin->resolved_at && !$keep->resolved_at
            && (!$keep->last_message_at || $twin->resolved_at->gt($keep->last_message_at))) {
            $keep->resolved_at = $twin->resolved_at;
            $keep->resolved_by = $twin->resolved_by;
            $keep->rating ??= $twin->rating;
            $keep->rating_note ??= $twin->rating_note;
            $keep->handle_seconds ??= $twin->handle_seconds;
        }

        // Permanent in-app clearing is a property of the CONTACT, not of
        // whichever twin happened to be visible when the admin pressed
        // delete. Keep the newest watermark pair as one unit; messages carry
        // their own crm_hidden_at markers, and the sweep below covers rows
        // moved from a twin whose import finished after the clear.
        if ($twin->cleared_at
            && (!$keep->cleared_at || $twin->cleared_at->gt($keep->cleared_at))) {
            $keep->cleared_at = $twin->cleared_at;
            $keep->cleared_before = $twin->cleared_before;
            $keep->cleared_by = $twin->cleared_by;
        }

        $keep->unread_count = ($keep->unread_count ?? 0) + ($twin->unread_count ?? 0);
        $keep->save();

        if ($keep->cleared_at && $keep->cleared_before) {
            WhatsAppMessage::where('conversation_id', $keep->id)
                ->whereNull('crm_hidden_at')
                ->where(function ($q) use ($keep) {
                    $q->where('timestamp', '<', $keep->cleared_before)
                      ->orWhere('created_at', '<=', $keep->cleared_at);
                })
                ->update(['crm_hidden_at' => $keep->cleared_at]);

            $freshMessage = WhatsAppMessage::where('conversation_id', $keep->id)
                ->whereNull('crm_hidden_at')
                ->where('created_at', '>', $keep->cleared_at)
                ->where('timestamp', '>=', $keep->cleared_before)
                ->orderByDesc('timestamp')
                ->orderByDesc('id')
                ->first();
            if ($freshMessage) {
                $keep->last_message_at = $freshMessage->timestamp ?? $freshMessage->created_at;
                $keep->last_message = $freshMessage->message;
                $keep->last_message_type = $freshMessage->message_type;
                $keep->last_message_direction = $freshMessage->direction;
                $keep->last_message_status = $freshMessage->status;
            } else {
                $keep->last_message_at = null;
                $keep->last_message = null;
                $keep->last_message_type = 'text';
                $keep->last_message_direction = 'incoming';
                $keep->last_message_status = null;
                $keep->unread_count = 0;
            }
            $keep->save();
        }

        $twin->delete();
    }

    /**
     * Merge any conversation in $session that represents the same contact as
     * $keep — matched by phone number or by a known LID→PN mapping.
     */
    public function mergeTwinsFor(WhatsAppSession $session, WhatsAppConversation $keep): void
    {
        $phone = $keep->contact_phone;
        if (!$phone) {
            return;
        }

        $pnJid = $phone . '@s.whatsapp.net';
        $twinJids = DB::table('whatsapp_lid_mappings')
            ->whereIn('pn', [$pnJid, $phone])
            ->pluck('lid')
            ->all();
        $twinJids = array_values(array_diff(
            array_merge([$pnJid], $twinJids),
            [$keep->contact_jid]
        ));

        $twins = WhatsAppConversation::where('session_id', $session->id)
            ->where('id', '!=', $keep->id)
            ->where(function ($q) use ($phone, $twinJids) {
                $q->where('contact_phone', $phone);
                if ($twinJids) {
                    $q->orWhereIn('contact_jid', $twinJids);
                }
            })
            ->get();

        foreach ($twins as $twin) {
            $this->mergeConversationInto($keep, $twin);
        }
    }

    /**
     * Merge the conversation keyed by a LID JID into the PN conversation now
     * that a senderLid→PN link was learned from live traffic.
     */
    public function mergeLidConversation(WhatsAppSession $session, string $lidJid, WhatsAppConversation $keep): void
    {
        $twin = WhatsAppConversation::where('session_id', $session->id)
            ->where('contact_jid', $lidJid)
            ->where('id', '!=', $keep->id)
            ->first();
        if ($twin) {
            $this->mergeConversationInto($keep, $twin);
        }
    }

    /**
     * Ask the engine to resolve counterpart JIDs for the session's contacts.
     * usync reveals a LID for a queried PN JID (and vice versa when the
     * account exposes it); each learned pair merges matching LID-keyed
     * conversations into their phone-number row.
     */
    public function resolveSessionTwins(WhatsAppSession $session): void
    {
        // Apply every stored mapping first — mappings learned from sender_pn
        // or history chunks resolve LIDs the usync query cannot.
        $this->applyStoredMappings($session);

        if (!$session->session_token) {
            return;
        }

        $jids = WhatsAppConversation::where('session_id', $session->id)
            ->pluck('contact_jid')
            ->filter(fn ($j) => $j && (str_ends_with($j, '@s.whatsapp.net') || str_ends_with($j, '@lid')))
            ->values()
            ->all();
        if (!$jids) {
            return;
        }

        try {
            $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
            $apiKey = config('services.whatsapp.api_key', 'wavixa-local-api-key-2026');

            $res = Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                ->timeout(15)
                ->post("{$engineUrl}/internal/lid/resolve", [
                    'sessionId' => $session->session_token,
                    'lids' => array_slice($jids, 0, 400),
                ]);

            $mappings = $res->ok() ? ($res->json('mappings') ?: []) : [];
            foreach ($mappings as $queried => $counterpart) {
                $lidJid = str_ends_with($queried, '@lid') ? $queried
                    : (str_ends_with($counterpart, '@lid') ? $counterpart : null);
                $pnJid = str_ends_with($queried, '@lid') ? $counterpart
                    : (str_ends_with($counterpart, '@lid') ? $queried : null);
                if (!$lidJid || !$pnJid) {
                    continue;
                }

                DB::table('whatsapp_lid_mappings')->updateOrInsert(
                    ['lid' => $lidJid],
                    ['pn' => $pnJid, 'updated_at' => now(), 'created_at' => now()]
                );
            }
        } catch (\Throwable $e) {
            Log::warning('LID twin resolution failed: ' . $e->getMessage());
        }

        // Engine may have learned new pairs — apply again.
        $this->applyStoredMappings($session);
    }

    /**
     * Batch-fetch WhatsApp profile picture URLs for conversations that do
     * not have one yet. WhatsApp CDN URLs are signed but long-lived.
     */
    public function fetchAvatars(WhatsAppSession $session, int $limit = 80, ?array $sessionIds = null): void
    {
        if (!$session->session_token) {
            return;
        }

        $convs = WhatsAppConversation::whereIn('session_id', $sessionIds ?: [$session->id])
            ->where(function ($q) {
                $q->whereNull('contact_avatar')
                  ->orWhere(function ($q2) {
                      // Retry misses once a day — the contact may upload a
                      // picture after the first lookup.
                      $q2->where('contact_avatar', '')
                         ->where('updated_at', '<', now()->subDay());
                  })
                  ->orWhere(function ($q3) {
                      // Stored CDN links are signed; once `oe` lapses the
                      // picture 403s and stays blank — re-queue it, retrying
                      // at most hourly while it keeps failing.
                      $q3->whereRaw(self::EXPIRED_AVATAR_SQL, [time()])
                         ->where('updated_at', '<', now()->subHour());
                  });
            })
            ->whereNotNull('contact_jid')
            ->where('contact_jid', '!=', '')
            ->where('contact_jid', 'not like', '%@broadcast%')
            ->limit($limit)
            ->get(['id', 'contact_jid']);

        if ($convs->isEmpty()) {
            return;
        }

        try {
            $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
            $apiKey = config('services.whatsapp.api_key', 'wavixa-local-api-key-2026');

            $res = Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                ->timeout(15)
                ->post("{$engineUrl}/internal/picture/resolve", [
                    'sessionId' => $session->session_token,
                    'jids' => $convs->pluck('contact_jid')->all(),
                ]);

            if (!$res->ok()) {
                return;
            }

            $pictures = $res->json('pictures') ?: [];
            foreach ($convs as $conv) {
                $url = $pictures[$conv->contact_jid] ?? null;
                if ($url) {
                    // CDN links expire — download once, serve our own copy
                    // forever so the avatar can never 403 again.
                    $local = $this->storeAvatarLocally($conv->id, $url);
                    $conv->update(['contact_avatar' => $local ?: $url]);
                } else {
                    // Mark misses so they are not re-queried every request —
                    // a refresh pass can clear the marker later.
                    $conv->update(['contact_avatar' => '']);
                }
            }
        } catch (\Throwable $e) {
            Log::warning('Avatar fetch failed: ' . $e->getMessage());
        }
    }

    /**
     * Re-resolve one conversation's avatar on demand via any connected
     * session, download it into local storage and update the row.
     * Returns the app-relative local path, or null when it can't be healed.
     */
    public function refreshConversationAvatar(WhatsAppConversation $conv): ?string
    {
        if (!$conv->contact_jid || str_contains($conv->contact_jid, '@broadcast')) {
            return null;
        }

        // Different devices get different picture-IQ results (contacts
        // privacy), so walk every connected session until one resolves.
        $sessions = WhatsAppSession::where('status', 'connected')
            ->whereNotNull('session_token')
            ->get();
        if ($sessions->isEmpty()) {
            return null;
        }

        $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
        $apiKey = config('services.whatsapp.api_key', 'wavixa-local-api-key-2026');

        foreach ($sessions as $session) {
            try {
                $res = Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                    ->timeout(8)
                    ->post("{$engineUrl}/internal/picture/resolve", [
                        'sessionId' => $session->session_token,
                        'jids' => [$conv->contact_jid],
                    ]);

                // JIDs contain dots (`x@s.whatsapp.net`) — `json()` dot-path
                // lookup would always miss, use array access like fetchAvatars.
                $pictures = $res->ok() ? ($res->json('pictures') ?: []) : [];
                $url = $pictures[$conv->contact_jid] ?? null;
                if (!$url) {
                    continue;
                }

                $local = $this->storeAvatarLocally($conv->id, $url);
                $conv->update(['contact_avatar' => $local ?: $url]);

                return $local;
            } catch (\Throwable $e) {
                Log::warning('On-demand avatar refresh failed: ' . $e->getMessage());
            }
        }

        // A transient picture-IQ miss must not bury a conversation that used
        // to have a picture — keep the stale URL so the hourly expired-URL
        // pass retries it, and only stamp the miss marker on rows that never
        // had one.
        if ($conv->contact_avatar === null) {
            $conv->update(['contact_avatar' => '']);
        }
        return null;
    }

    /** Download a signed CDN avatar once into local storage; returns the
     *  app-relative path to store (null when the download fails). */
    private function storeAvatarLocally(int $convId, string $url): ?string
    {
        try {
            $img = \Illuminate\Support\Facades\Http::timeout(10)->get($url);
            if (!$img->successful() || !$img->body()) {
                return null;
            }
            $dir = storage_path('app/avatars');
            if (!is_dir($dir)) {
                mkdir($dir, 0755, true);
            }
            $file = "{$dir}/{$convId}.jpg";
            file_put_contents($file, $img->body());
            return "/api/crm/avatar/{$convId}";
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * Batch-resolve WhatsApp @usernames for conversations that never got one
     * from a history chunk. NULL = not queried yet, '' = checked (no handle,
     * retried after a day), string = the handle.
     */
    public function fetchUsernames(WhatsAppSession $session, int $limit = 100): void
    {
        if (!$session->session_token) {
            return;
        }

        $convs = WhatsAppConversation::where('session_id', $session->id)
            ->where(function ($q) {
                $q->whereNull('contact_username')
                  ->orWhere(function ($q2) {
                      $q2->where('contact_username', '')
                         ->where('updated_at', '<', now()->subDay());
                  });
            })
            ->whereNotNull('contact_jid')
            ->where('contact_jid', '!=', '')
            ->where('contact_jid', 'not like', '%@g.us')
            ->where('contact_jid', 'not like', '%@broadcast%')
            ->limit($limit)
            ->get(['id', 'contact_jid']);

        if ($convs->isEmpty()) {
            return;
        }

        try {
            $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
            $apiKey = config('services.whatsapp.api_key', 'wavixa-local-api-key-2026');

            $res = Http::withHeaders(['Authorization' => 'Bearer ' . $apiKey])
                ->timeout(15)
                ->post("{$engineUrl}/internal/usernames", [
                    'sessionId' => $session->session_token,
                    'jids' => $convs->pluck('contact_jid')->all(),
                ]);

            if (!$res->ok()) {
                return;
            }

            $usernames = $res->json('usernames') ?: [];
            foreach ($convs as $conv) {
                $conv->update(['contact_username' => $usernames[$conv->contact_jid] ?? '']);
            }
        } catch (\Throwable $e) {
            Log::warning('Username fetch failed: ' . $e->getMessage());
        }
    }

    /**
     * Re-key or merge LID-keyed conversations using mappings already
     * persisted in whatsapp_lid_mappings.
     */
    public function applyStoredMappings(WhatsAppSession $session): void
    {
        // Only touch mappings for LIDs this session actually carries — the
        // table holds every account's pairs (thousands of rows).
        $lids = WhatsAppConversation::where('session_id', $session->id)
            ->where('contact_jid', 'like', '%@lid')
            ->pluck('contact_jid');
        if ($lids->isEmpty()) {
            return;
        }

        $pairs = DB::table('whatsapp_lid_mappings')->whereIn('lid', $lids)->pluck('pn', 'lid');
        foreach ($pairs as $lidJid => $pnJid) {
            if (!is_string($pnJid) || !str_ends_with($pnJid, '@s.whatsapp.net')) {
                continue;
            }

            $lidConv = WhatsAppConversation::where('session_id', $session->id)
                ->where('contact_jid', $lidJid)
                ->first();
            if (!$lidConv) {
                continue;
            }

            $pnConv = WhatsAppConversation::where('session_id', $session->id)
                ->where('contact_jid', $pnJid)
                ->first();

            if ($pnConv) {
                $this->mergeConversationInto($pnConv, $lidConv);
            } else {
                $lidConv->contact_jid = $pnJid;
                $lidConv->contact_phone = preg_replace('/\D/', '', explode('@', $pnJid)[0]);
                $lidConv->save();
            }
        }
    }

}
