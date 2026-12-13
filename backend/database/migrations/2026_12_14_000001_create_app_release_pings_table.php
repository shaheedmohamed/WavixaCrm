<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('app_release_pings', function (Blueprint $table) {
            $table->id();
            // One row per install — the heartbeat upserts, so the table stays
            // bounded at device count no matter how often the app pings.
            $table->string('install_id', 80)->unique();
            $table->unsignedBigInteger('user_id')->nullable()->index();
            $table->string('app_version', 40)->nullable();
            $table->unsignedInteger('version_code')->default(0)->index();
            $table->string('device', 160)->nullable();
            // Cold-start counter: every app start bumps this — a fast-growing
            // count per install is the "app closes/reopens by itself" signal.
            $table->unsignedInteger('sessions_count')->default(0);
            $table->timestamp('session_started_at')->nullable();
            $table->unsignedInteger('uptime_seconds')->default(0);
            $table->timestamp('last_ping_at')->nullable()->index();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('app_release_pings');
    }
};
