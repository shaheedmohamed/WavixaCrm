<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->string('owner_notify_phone', 32)->nullable()->after('guard_exempt_phones');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_settings', function (Blueprint $table) {
            $table->dropColumn('owner_notify_phone');
        });
    }
};
