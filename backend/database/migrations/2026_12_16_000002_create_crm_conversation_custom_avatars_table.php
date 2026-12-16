<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Per-user "تميّز بصورة" — a picked image that replaces the contact's
        // profile picture for THIS user only. Rows exist on every
        // session/LID twin (same write fan-out as crm_conversation_mutes);
        // the file lives under storage/app/avatars/custom/{user_id}/ and is
        // served through streamAvatar so every avatar render picks it up.
        Schema::create('crm_conversation_custom_avatars', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('conversation_id');
            $table->unsignedBigInteger('user_id');
            // storage-relative path (app/…), same file for all twin rows.
            $table->string('image_path', 255);
            $table->timestamps();
            $table->unique(['conversation_id', 'user_id']);
            $table->index('conversation_id');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_conversation_custom_avatars');
    }
};
