<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * WhatsApp-status parity, part 1 — storage.
     *
     * whatsapp_status_viewers: who watched/liked/reacted to OUR stories —
     * filled from `from=status@broadcast` read receipts plus reaction
     * messages, powers the "شوهدت من N" sheet.
     * whatsapp_status_mutes: per-user mute of a poster (the muted updates
     * section is a UI preference, like WhatsApp's silent mute).
     * whatsapp_sessions.status_privacy: the account's audience setting —
     * {mode: 'contacts'|'except'|'only', list: [phone,…]} — mirrored from
     * WhatsApp's "خصوصية الحالة" and used to build statusJidList on post.
     * whatsapp_statuses.my_reaction: our emoji on someone else's story so
     * the viewer can show the reaction chip state.
     */
    public function up(): void
    {
        Schema::create('whatsapp_status_viewers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('status_id');
            $table->string('viewer_phone', 40);
            $table->timestamp('viewed_at')->nullable();
            $table->timestamp('liked_at')->nullable();
            $table->string('reaction', 16)->nullable();
            $table->timestamps();
            $table->unique(['status_id', 'viewer_phone']);
            $table->index('status_id');
        });

        Schema::create('whatsapp_status_mutes', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id');
            $table->string('poster_phone', 40);
            $table->timestamps();
            $table->unique(['user_id', 'poster_phone']);
        });

        Schema::table('whatsapp_sessions', function (Blueprint $table) {
            $table->json('status_privacy')->nullable()->after('warmup_exempt');
        });

        Schema::table('whatsapp_statuses', function (Blueprint $table) {
            $table->string('my_reaction', 16)->nullable()->after('viewed_at');
            // Audience jids the post was fanned out to — the REVOKE on
            // delete must reach the same set (privacy may change after).
            $table->json('audience')->nullable()->after('my_reaction');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('whatsapp_status_viewers');
        Schema::dropIfExists('whatsapp_status_mutes');
        Schema::table('whatsapp_sessions', function (Blueprint $table) {
            $table->dropColumn('status_privacy');
        });
        Schema::table('whatsapp_statuses', function (Blueprint $table) {
            $table->dropColumn(['my_reaction', 'audience']);
        });
    }
};
