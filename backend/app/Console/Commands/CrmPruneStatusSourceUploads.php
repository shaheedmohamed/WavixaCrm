<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Multi-segment status uploads preserve one temporary master video server-
 * side. The final segment normally deletes it, but an abandoned queue must
 * not leak a multi-hundred-MB file forever — expire rows after 12h.
 */
class CrmPruneStatusSourceUploads extends Command
{
    protected $signature = 'crm:prune-status-source-uploads';
    protected $description = 'Delete expired temporary source uploads used by segmented video statuses';

    public function handle(): int
    {
        $base = rtrim(public_path('storage/crm_media'), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR;
        $deleted = 0;
        $rows = DB::table('crm_status_source_uploads')
            ->orderBy('id')
            ->limit(500)
            ->get();

        foreach ($rows as $row) {
            $path = (string) ($row->path ?? '');
            $exists = $path !== '' && str_starts_with($path, $base) && is_file($path);
            $expired = strtotime((string) $row->expires_at) < time();
            if (!$expired && $exists) continue;
            if ($exists) @unlink($path);
            DB::table('crm_status_source_uploads')->where('id', $row->id)->delete();
            $deleted++;
        }

        $this->info("deleted={$deleted}");
        return self::SUCCESS;
    }
}
