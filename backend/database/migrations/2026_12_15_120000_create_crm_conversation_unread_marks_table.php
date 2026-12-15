<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Per-user "mark as unread" flag — the app kept it in AsyncStorage
        // only, so the server-side "غير مقروءة" filter (unread_count > 0)
        // never saw marked chats. Mirrors crm_conversation_mutes shape:
        // a row lands on every session/LID twin of the chat, and the
        // conversations payload exposes it as marked_unread.
        Schema::create('crm_conversation_unread_marks', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('conversation_id');
            $table->unsignedBigInteger('user_id');
            $table->timestamps();
            $table->unique(['conversation_id', 'user_id']);
            $table->index('conversation_id');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_conversation_unread_marks');
    }
};
