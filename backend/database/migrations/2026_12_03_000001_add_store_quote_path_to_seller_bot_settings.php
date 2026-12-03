<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->string('store_quote_path')->nullable()->after('store_order_path');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->dropColumn('store_quote_path');
        });
    }
};
