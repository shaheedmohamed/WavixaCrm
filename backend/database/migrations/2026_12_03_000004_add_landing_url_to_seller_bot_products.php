<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Ad-click landing domain (https://<slug>.suqlive.com) — the CTWA
        // ad's sourceUrl matches it host-for-host, so a clicked ad resolves
        // to the exact product without any fuzzy guessing.
        Schema::table('seller_bot_products', function (Blueprint $table) {
            $table->string('landing_url', 1000)->nullable()->after('url');
        });
    }

    public function down(): void
    {
        Schema::table('seller_bot_products', function (Blueprint $table) {
            $table->dropColumn('landing_url');
        });
    }
};
