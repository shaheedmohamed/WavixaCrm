<?php

namespace App\Console\Commands;

use App\Jobs\ResolvePendingMediaJob;
use App\Models\WhatsAppMessage;
use Illuminate\Console\Command;

/**
 * Sweep media rows that still have CDN coords but no local file — the heal
 * queue patches each through the engine's download+decrypt endpoint so the
 * app never sits on an empty bubble waiting for a lazy fetch. Catches rows
 * the dispatch-on-write path misses (rows synced before it existed, dropped
 * jobs, rows whose meta only arrived in a later chunk). failCount inside
 * media_meta stops hopeless rows (genuinely expired CDN copies) from being
 * retried forever.
 */
class CrmResolvePendingMedia extends Command
{
    protected $signature = 'crm:resolve-pending-media';
    protected $description = 'Queue media downloads for message rows with media_meta but no media_url';

    private const MAX_DISPATCH_PER_RUN = 20;
    private const CANDIDATE_LIMIT = 60;
    private const ROW_AGE_DAYS = 7;

    public function handle(): int
    {
        $candidates = WhatsAppMessage::whereNull('media_url')
            ->whereIn('message_type', ['image', 'video', 'audio', 'voice', 'document', 'sticker'])
            ->whereNotNull('media_meta->mediaKey')
            ->where('created_at', '>=', now()->subDays(self::ROW_AGE_DAYS))
            ->orderByDesc('id')
            ->limit(self::CANDIDATE_LIMIT)
            ->get(['id', 'message_type', 'media_url', 'media_meta']);

        $dispatched = 0;
        foreach ($candidates as $row) {
            if ($dispatched >= self::MAX_DISPATCH_PER_RUN) {
                break;
            }
            if (!ResolvePendingMediaJob::needsResolve($row)) {
                continue;
            }
            dispatch(ResolvePendingMediaJob::forRow($row->id));
            $dispatched++;
        }

        if ($dispatched) {
            $this->info("Queued {$dispatched} media resolves");
        }
        return self::SUCCESS;
    }
}
