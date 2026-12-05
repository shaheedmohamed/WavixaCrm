<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->json('guard_exempt_phones')->nullable()->after('human_pause_minutes');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->dropColumn('guard_exempt_phones');
        });
    }
};
