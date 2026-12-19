<?php

namespace App\Services;

use App\Models\CrmSticker;
use App\Models\User;
use App\Models\WhatsAppMessage;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * The tenant's sticker collection behind the mobile picker.
 *
 * WhatsApp-faithful semantics: every sticker that passes through the tenant's
 * chats joins the library automatically (the «recent» lane — deduped by file
 * content hash, ranked by last use), and tapping «حفظ في الملصقات» in a chat
 * flips `favorite` so it pins to the top. Files live in crm_media like any
 * other message media — the table stores references, never copies.
 */
class CrmStickerLibrary
{
    /** webp sticker files are tiny (20-150KB); hashing a scan page costs ms. */
    private const SCAN_LIMIT = 200;
    private const LIST_LIMIT = 120;

    /**
     * Fold the tenant's newest sticker messages into the library, then return
     * the picker payload — favorites first, then recents by last use.
     * Self-healing: only files not yet hashed cost disk reads.
     */
    public function syncAndList(User $owner): array
    {
        $sessionIds = DB::table('whatsapp_sessions')
            ->where('user_id', $owner->id)
            ->pluck('id');

        if ($sessionIds->isNotEmpty()) {
            $rows = WhatsAppMessage::whereIn('session_id', $sessionIds)
                ->where('message_type', 'sticker')
                ->whereNotNull('media_url')
                ->orderByDesc('timestamp')
                ->orderByDesc('id')
                ->limit(self::SCAN_LIMIT)
                ->get(['id', 'media_url', 'timestamp']);

            foreach ($rows as $row) {
                $this->capture($owner, (string) $row->media_url, $row->timestamp);
            }
        }

        // Strict most-recently-used ordering (owner request) — favorites keep
        // their star badge but do NOT pin to the top; whatever you actually
        // used last leads the grid, like WhatsApp's recents lane.
        $items = CrmSticker::where('owner_id', $owner->id)
            ->orderByDesc('last_used_at')
            ->orderByDesc('id')
            ->limit(self::LIST_LIMIT)
            ->get();

        return [
            'success' => true,
            'stickers' => $items->map(fn (CrmSticker $s) => [
                'id' => $s->id,
                'media_url' => $s->media_url,
                'width' => $s->width,
                'height' => $s->height,
                'is_animated' => (bool) $s->is_animated,
                'favorite' => (bool) $s->favorite,
                'last_used_at' => optional($s->last_used_at)?->toIso8601String(),
            ])->values(),
        ];
    }

    /**
     * «حفظ في الملصقات» from a chat bubble — capture the message's sticker
     * file and pin it as a favorite. Idempotent by content hash.
     */
    public function favoriteFromMessage(User $owner, int $messageId): ?CrmSticker
    {
        $sessionIds = DB::table('whatsapp_sessions')
            ->where('user_id', $owner->id)
            ->pluck('id');

        $message = WhatsAppMessage::whereIn('session_id', $sessionIds)
            ->where('id', $messageId)
            ->where('message_type', 'sticker')
            ->first();

        if (!$message || !$message->media_url) {
            return null;
        }

        $sticker = $this->capture($owner, (string) $message->media_url, $message->timestamp);
        if ($sticker && !$sticker->favorite) {
            $sticker->favorite = true;
            $sticker->save();
        }
        return $sticker;
    }

    /**
     * Upsert one sticker file into the library by content hash. Returns null
     * when the file is missing/unreadable — dangling media rows must not
     * poison the picker. Media written under another tenant's crm_media dir
     * is the same shared storage on this deployment, so path resolution is
     * uniform.
     */
    public function capture(User $owner, string $mediaUrl, $timestamp = null): ?CrmSticker
    {
        $path = $this->localPath($mediaUrl);
        if (!$path || !is_file($path)) {
            return null;
        }
        $bytes = @file_get_contents($path);
        if (!is_string($bytes) || $bytes === '') {
            return null;
        }
        $sha = hash('sha256', $bytes);
        $info = $this->parseWebp($bytes);
        $usedAt = $timestamp ? Carbon::parse($timestamp) : now();

        $sticker = CrmSticker::where('owner_id', $owner->id)->where('sha256', $sha)->first();
        if ($sticker) {
            // A re-sighting refreshes recency but never demotes favorites or
            // rewrites identity fields.
            if (!$sticker->last_used_at || $usedAt->gt($sticker->last_used_at)) {
                $sticker->last_used_at = $usedAt;
                $sticker->save();
            }
            return $sticker;
        }

        return CrmSticker::create([
            'owner_id' => $owner->id,
            'sha256' => $sha,
            'media_url' => $mediaUrl,
            'width' => $info['width'] ?? null,
            'height' => $info['height'] ?? null,
            'is_animated' => $info['animated'] ?? false,
            'favorite' => false,
            'last_used_at' => $usedAt,
        ]);
    }

    /**
     * Strictly confine media_url values to the crm_media storage dirs.
     * CRM-uploaded files live in this backend's storage; engine-downloaded
     * media lands in the MAIN Wavixa backend tree — both are canonical, so
     * resolution tries the CRM tree first then the main one.
     */
    private function localPath(string $mediaUrl): ?string
    {
        $path = parse_url($mediaUrl, PHP_URL_PATH) ?: '';
        if (!str_starts_with($path, '/storage/crm_media/')) {
            return null;
        }
        $name = basename($path);
        if ($name === '' || str_contains($name, '..')) {
            return null;
        }
        foreach ([
            public_path('storage/crm_media/' . $name),
            '/var/www/Wavixa/backend/public/storage/crm_media/' . $name,
        ] as $candidate) {
            if (is_file($candidate)) {
                return $candidate;
            }
        }
        return null;
    }

    /**
     * webp RIFF parse — same chunk layout as the engine's parseWebpInfo:
     * VP8X (animated/extended), VP8 (lossy), VP8L (lossless).
     */
    private function parseWebp(string $buf): ?array
    {
        $len = strlen($buf);
        if ($len < 30 || substr($buf, 0, 4) !== 'RIFF' || substr($buf, 8, 4) !== 'WEBP') {
            return null;
        }
        $fourcc = substr($buf, 12, 4);
        if ($fourcc === 'VP8X') {
            $flags = ord($buf[20]);
            $width = (ord($buf[24]) | (ord($buf[25]) << 8) | (ord($buf[26]) << 16)) + 1;
            $height = (ord($buf[27]) | (ord($buf[28]) << 8) | (ord($buf[29]) << 16)) + 1;
            return ['width' => $width, 'height' => $height, 'animated' => (bool) ($flags & 0x02)];
        }
        if ($fourcc === 'VP8L') {
            if (ord($buf[20]) !== 0x2f) {
                return null;
            }
            $bits = unpack('V', substr($buf, 21, 4))[1];
            return [
                'width' => ($bits & 0x3fff) + 1,
                'height' => (($bits >> 14) & 0x3fff) + 1,
                'animated' => false,
            ];
        }
        if ($fourcc === 'VP8 ') {
            if (ord($buf[23]) !== 0x9d || ord($buf[24]) !== 0x01 || ord($buf[25]) !== 0x2a) {
                return null;
            }
            $wh = unpack('v2', substr($buf, 26, 4));
            return ['width' => $wh[1] & 0x3fff, 'height' => $wh[2] & 0x3fff, 'animated' => false];
        }
        return null;
    }
}
