<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('seller_bot_conversations', function (Blueprint $table) {
            $table->json('last_products')->nullable()->after('collected');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_conversations', function (Blueprint $table) {
            $table->dropColumn('last_products');
        });
    }
};
