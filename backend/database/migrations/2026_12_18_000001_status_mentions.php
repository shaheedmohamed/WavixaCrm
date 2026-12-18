<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// whatsapp_statuses.mentions — account jids @-mentioned in this status
// (≤5, WhatsApp's picker cap). Set on outgoing posts; incoming statuses
// whose contextInfo.mentionedJid carries our JID get ['self'] semantics
// via mentioned_me flag consumers read off the same column's presence.
return new class extends Migration {
    public function up(): void
    {
        Schema::table('whatsapp_statuses', function (Blueprint $table) {
            $table->json('mentions')->nullable()->after('audience');
        });
    }

    public function down(): void
    {
        Schema::table('whatsapp_statuses', function (Blueprint $table) {
            $table->dropColumn('mentions');
        });
    }
};
