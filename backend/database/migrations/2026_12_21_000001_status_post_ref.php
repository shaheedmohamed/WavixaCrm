<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// whatsapp_statuses.post_ref — client-generated idempotency key for status
// posts. The mobile statusOutbox stamps every queued job with one ref and
// reuses it across ALL retries (inline, manual, after restart). If a post
// times out server-side after the engine already fanned out (the "100%
// then nothing" 504 window), the retry hits this index and returns the
// already-created row instead of double-posting a duplicate story.
return new class extends Migration {
    public function up(): void
    {
        Schema::table('whatsapp_statuses', function (Blueprint $table) {
            $table->string('post_ref', 64)->nullable()->after('message_id');
            $table->index(['user_id', 'post_ref'], 'ws_user_post_ref');
        });
    }

    public function down(): void
    {
        Schema::table('whatsapp_statuses', function (Blueprint $table) {
            $table->dropIndex('ws_user_post_ref');
            $table->dropColumn('post_ref');
        });
    }
};
