<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Local mirror of the store catalog — refreshed on a schedule so the
        // bot knows every product (including new arrivals) without relying
        // on the store's strict phrase-match `q` search, which is the root
        // cause of false "مش موجود" replies.
        Schema::create('seller_bot_products', function (Blueprint $table) {
            $table->id();
            $table->foreignId('seller_bot_setting_id')->constrained('seller_bot_settings')->cascadeOnDelete();
            $table->string('product_id', 64);
            $table->string('name', 500);
            $table->string('name_search', 500)->nullable();
            $table->decimal('price', 12, 2)->nullable();
            $table->decimal('old_price', 12, 2)->nullable();
            $table->integer('stock')->nullable();
            $table->decimal('shipping_fee', 12, 2)->nullable();
            $table->text('description')->nullable();
            $table->string('image', 1000)->nullable();
            $table->string('url', 1000)->nullable();
            $table->string('category', 255)->nullable();
            $table->json('offers')->nullable();
            $table->timestamp('synced_at')->nullable();
            $table->timestamps();

            $table->unique(['seller_bot_setting_id', 'product_id'], 'sbp_setting_product_unique');
            $table->index('seller_bot_setting_id');
        });

        // How long a manual reply (phone app / CRM / any non-bot send) mutes
        // the bot on that conversation. 0 = takeover feature off.
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->unsignedSmallInteger('human_pause_minutes')->default(15)->after('context_limit');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->dropColumn('human_pause_minutes');
        });
        Schema::dropIfExists('seller_bot_products');
    }
};
