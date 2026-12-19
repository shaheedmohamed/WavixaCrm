<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Disk-space governor for status media. The whatsapp-engine eagerly downloads
 * every contact story into the shared crm_media store, but the app only ever
 * renders the last 30 hours — everything older is invisible dead weight, and
 * at ~3.4GB/day it was on track to fill the whole disk. This prune deletes
 * BOTH the media file and the status row once a story passes the retention
 * window (default 48h, owner decision 2026-12-19), so the store stays bounded
 * at roughly a few days of volume instead of growing forever.
 *
 * Safety rails:
 *  - a basename referenced by ANY whatsapp_messages row is never unlinked
 *    (chat media is out of scope for this prune);
 *  - a basename still referenced by a newer-than-window status is kept;
 *  - only `media_*` / `crm_*` filenames inside the two known crm_media
 *    directories are ever touched — nothing else on disk is reachable.
 */
class CrmPruneStatusMedia extends Command
{
    protected $signature = 'crm:prune-status-media
        {--hours=48 : Retention window in hours — statuses older than this are pruned}
        {--dry : Report what would be deleted without touching anything}';

    protected $description = 'Delete expired status media files + rows past the retention window';

    private const ENGINE_MEDIA_DIR = '/var/www/Wavixa/backend/storage/app/public/crm_media';

    public function handle(): int
    {
        $hours = max(1, (int) $this->option('hours'));
        $dry = (bool) $this->option('dry');
        $cutoff = now()->subHours($hours);

        // Protected basenames — chat message media is never in scope.
        $protected = [];
        DB::table('whatsapp_messages')
            ->whereNotNull('media_url')
            ->orderBy('id')
            ->chunk(2000, function ($rows) use (&$protected) {
                foreach ($rows as $row) {
                    $name = $this->basenameOf($row->media_url);
                    if ($name) $protected[$name] = true;
                }
            });

        // Basenames still live inside the retention window.
        DB::table('whatsapp_statuses')
            ->whereNotNull('media_url')
            ->where('posted_at', '>=', $cutoff)
            ->orderBy('id')
            ->chunk(1000, function ($rows) use (&$protected) {
                foreach ($rows as $row) {
                    $name = $this->basenameOf($row->media_url);
                    if ($name) $protected[$name] = true;
                }
            });

        $localMediaDir = public_path('storage/crm_media');

        $rowsDeleted = 0;
        $filesDeleted = 0;
        $bytesFreed = 0;
        $filesMissing = 0;
        $keptShared = 0;

        DB::table('whatsapp_statuses')
            ->where('posted_at', '<', $cutoff)
            ->orderBy('id')
            ->chunkById(500, function ($rows) use (
                &$rowsDeleted, &$filesDeleted, &$bytesFreed, &$filesMissing, &$keptShared,
                $protected, $localMediaDir, $dry
            ) {
                $ids = [];
                foreach ($rows as $row) {
                    $ids[] = $row->id;
                    $name = $this->basenameOf($row->media_url);
                    if (!$name) continue;
                    if (isset($protected[$name])) {
                        // Same file re-referenced by a live row — the row goes,
                        // the file stays.
                        $keptShared++;
                        continue;
                    }
                    if (!$this->isSafeMediaName($name)) continue;

                    $found = false;
                    foreach ([self::ENGINE_MEDIA_DIR, $localMediaDir] as $dir) {
                        $path = $dir . '/' . $name;
                        if (!is_file($path)) continue;
                        // Containment check — never follow a symlink out of the dir.
                        $real = realpath($path);
                        if ($real === false || !str_starts_with($real, realpath($dir) . '/')) continue;
                        $found = true;
                        $size = (int) @filesize($real);
                        if ($dry) {
                            $filesDeleted++;
                            $bytesFreed += $size;
                        } elseif (@unlink($real)) {
                            $filesDeleted++;
                            $bytesFreed += $size;
                        }
                    }
                    if (!$found) $filesMissing++;
                }

                if (!$dry && $ids) {
                    $rowsDeleted += DB::table('whatsapp_statuses')->whereIn('id', $ids)->delete();
                } else {
                    $rowsDeleted += count($ids);
                }
            }, 'id');

        $gb = number_format($bytesFreed / 1e9, 2);
        $verb = $dry ? '[dry-run] would prune' : 'pruned';
        $this->info("{$verb}: {$rowsDeleted} status rows, {$filesDeleted} media files ({$gb} GB), {$filesMissing} already-missing, {$keptShared} shared-file keeps");

        return self::SUCCESS;
    }

    private function basenameOf(?string $url): ?string
    {
        if (!$url) return null;
        $path = parse_url($url, PHP_URL_PATH) ?: $url;
        $name = basename((string) $path);
        return $name !== '' ? $name : null;
    }

    private function isSafeMediaName(string $name): bool
    {
        return (bool) preg_match('/^(media|crm)_[A-Za-z0-9_]+\.[A-Za-z0-9]{1,5}$/', $name);
    }
}
