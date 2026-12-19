<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Per-tenant sticker library — the picker's backing store. Rows are
 * auto-captured from sticker messages that pass through the tenant's chats
 * (deduped by content sha256, so the same sticker re-sent in 50 chats is one
 * row) and manually favorited from chat bubbles. `favorite` pins a row to
 * the top of the picker; everything else ranks by last_used_at like
 * WhatsApp's recents.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::create('crm_stickers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('owner_id')->index();
            $table->string('sha256', 64);
            $table->string('media_url', 500);
            $table->unsignedSmallInteger('width')->nullable();
            $table->unsignedSmallInteger('height')->nullable();
            $table->boolean('is_animated')->default(false);
            $table->boolean('favorite')->default(false)->index();
            $table->timestamp('last_used_at')->nullable()->index();
            $table->timestamps();
            $table->unique(['owner_id', 'sha256']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_stickers');
    }
};
