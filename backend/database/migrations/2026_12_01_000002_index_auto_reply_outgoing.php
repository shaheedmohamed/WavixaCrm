<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // outgoingIsSystemSend() looks up this column on every fromMe echo.
        Schema::table('whatsapp_auto_reply_logs', function (Blueprint $table) {
            $table->index('outgoing_message_id');
        });
    }

    public function down(): void
    {
        Schema::table('whatsapp_auto_reply_logs', function (Blueprint $table) {
            $table->dropIndex(['outgoing_message_id']);
        });
    }
};
