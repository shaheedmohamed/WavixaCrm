<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Post-confirmation upsell guard — ProcessSellerBotUpsellJob fires once
        // per order; the timestamp doubles as "already pitched" so a duplicate
        // confirm path can't send it twice.
        Schema::table('seller_bot_orders', function (Blueprint $table) {
            $table->timestamp('upsell_sent_at')->nullable()->after('confirmed_at');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_orders', function (Blueprint $table) {
            $table->dropColumn('upsell_sent_at');
        });
    }
};
