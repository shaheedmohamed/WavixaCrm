<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * The media-library endpoint pages newest-first across ALL conversations
 * (ORDER BY timestamp DESC, id DESC). Without a timestamp stream index MySQL
 * filtered by message_type and filesorted ~70k rows per page — 1-3.5s for the
 * first paint. This composite lets it scan backwards in exact output order
 * and stop after `limit` matches (measured: 924ms → ~15ms on 352k rows).
 * INPLACE/NONE keeps the write path online on production.
 */
return new class extends Migration
{
    public function up(): void
    {
        $exists = DB::select("SHOW INDEX FROM whatsapp_messages WHERE Key_name = 'wa_msgs_ts_id'");
        if (!$exists) {
            DB::statement('ALTER TABLE whatsapp_messages ADD INDEX wa_msgs_ts_id (timestamp, id), ALGORITHM=INPLACE, LOCK=NONE');
        }
    }

    public function down(): void
    {
        $exists = DB::select("SHOW INDEX FROM whatsapp_messages WHERE Key_name = 'wa_msgs_ts_id'");
        if ($exists) {
            DB::statement('ALTER TABLE whatsapp_messages DROP INDEX wa_msgs_ts_id, ALGORITHM=INPLACE, LOCK=NONE');
        }
    }
};
