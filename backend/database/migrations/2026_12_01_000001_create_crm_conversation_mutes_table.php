<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Per-user conversation mute — the app's local (AsyncStorage) mute only
        // hid the badge on one device; push notifications kept ringing because
        // the backend never knew. Webhook push targets skip muted users.
        Schema::create('crm_conversation_mutes', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('conversation_id');
            $table->unsignedBigInteger('user_id');
            // NULL = muted forever ("دائماً"), else the mute's expiry.
            $table->timestamp('muted_until')->nullable();
            $table->timestamps();
            $table->unique(['conversation_id', 'user_id']);
            $table->index('conversation_id');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_conversation_mutes');
    }
};
