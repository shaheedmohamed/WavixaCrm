<?php

namespace App\Console\Commands;

use App\Services\CrmStickerLibrary;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * One-shot seed for the sticker picker: folds every sticker message the
 * tenant ever received or sent into crm_stickers (deduped by content hash).
 * Ongoing capture is lazy inside GET /crm/stickers — this exists so the
 * FIRST picker open already shows «كل الاستيكرات» instead of only the last
 * 200-message scan window.
 */
class CrmBackfillStickers extends Command
{
    protected $signature = 'crm:backfill-stickers {--owner= : restrict to one owner user id}';
    protected $description = 'Seed crm_stickers from the full sticker message history';

    public function handle(CrmStickerLibrary $library): int
    {
        $ownerQuery = User::query()->whereNull('crm_parent_id');
        if ($this->option('owner')) {
            $ownerQuery->where('id', (int) $this->option('owner'));
        }
        $owners = $ownerQuery->get(['id']);
        $totalNew = 0;

        foreach ($owners as $owner) {
            $sessionIds = DB::table('whatsapp_sessions')->where('user_id', $owner->id)->pluck('id');
            if ($sessionIds->isEmpty()) {
                continue;
            }
            $before = DB::table('crm_stickers')->where('owner_id', $owner->id)->count();
            $captured = 0;
            DB::table('whatsapp_messages')
                ->whereIn('session_id', $sessionIds)
                ->where('message_type', 'sticker')
                ->whereNotNull('media_url')
                ->orderBy('id')
                ->select(['id', 'media_url', 'timestamp'])
                ->chunk(500, function ($rows) use ($library, $owner, &$captured) {
                    foreach ($rows as $row) {
                        if ($library->capture($owner, (string) $row->media_url, $row->timestamp)) {
                            $captured++;
                        }
                    }
                });
            $after = DB::table('crm_stickers')->where('owner_id', $owner->id)->count();
            $this->info("owner {$owner->id}: {$captured} files scanned, " . ($after - $before) . ' new stickers');
            $totalNew += $after - $before;
        }

        $this->info("done — {$totalNew} stickers seeded");
        return self::SUCCESS;
    }
}
