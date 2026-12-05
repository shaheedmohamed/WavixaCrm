<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Batch-processing cursor — ProcessSellerBotMessageJob debounces a few
        // seconds then merges every unprocessed incoming row into ONE seller
        // turn, so a customer firing 4 rapid fragments gets one coherent
        // reply instead of four half-context answers.
        Schema::table('seller_bot_conversations', function (Blueprint $table) {
            $table->unsignedBigInteger('last_incoming_id')->nullable()->after('last_products');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_conversations', function (Blueprint $table) {
            $table->dropColumn('last_incoming_id');
        });
    }
};
