<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('whatsapp_conversations', function (Blueprint $table) {
            if (!Schema::hasColumn('whatsapp_conversations', 'pinned_at')) {
                // When the pin was placed — the pinned block sorts by this,
                // NOT last_message_at, so a fresh message can never move a
                // pinned chat out of its slot.
                $table->timestamp('pinned_at')->nullable()->after('is_pinned');
            }
        });

        // Seed existing pins with their last activity so today's visible
        // pinned order freezes exactly where it is.
        DB::table('whatsapp_conversations')
            ->where('is_pinned', true)
            ->whereNull('pinned_at')
            ->update(['pinned_at' => DB::raw('last_message_at')]);
        // last_message_at can be NULL — fall back to row creation so every
        // pinned row still gets a stable, non-moving timestamp.
        DB::table('whatsapp_conversations')
            ->where('is_pinned', true)
            ->whereNull('pinned_at')
            ->update(['pinned_at' => DB::raw('created_at')]);
    }

    public function down(): void
    {
        Schema::table('whatsapp_conversations', function (Blueprint $table) {
            if (Schema::hasColumn('whatsapp_conversations', 'pinned_at')) {
                $table->dropColumn('pinned_at');
            }
        });
    }
};
