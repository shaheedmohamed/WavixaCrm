<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('crm_alert_prefs', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('owner_id')->unique();
            $table->boolean('enabled')->default(true);
            // Unanswered-conversation watchdog.
            $table->boolean('alert_wait')->default(true);
            $table->unsignedSmallInteger('wait_minutes')->default(10);
            // Device went offline.
            $table->boolean('alert_device_down')->default(true);
            // An agent hit their open-chat cap.
            $table->boolean('alert_agent_cap')->default(true);
            // Keyword tripwire — JSON array of phrases matched against
            // incoming message bodies.
            $table->json('keywords')->nullable();
            // Optional HH:MM daily-summary push.
            $table->string('daily_report_at', 5)->nullable();
            $table->timestamps();
        });

        Schema::create('crm_alerts', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('owner_id')->index();
            // wait_timeout | device_down | agent_cap | keyword | daily_report
            $table->string('type', 40)->index();
            $table->unsignedBigInteger('conversation_id')->nullable()->index();
            $table->unsignedBigInteger('session_id')->nullable();
            $table->string('title', 200);
            $table->text('body')->nullable();
            $table->json('meta')->nullable();
            $table->timestamp('read_at')->nullable();
            $table->timestamps();
            $table->index(['owner_id', 'created_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_alerts');
        Schema::dropIfExists('crm_alert_prefs');
    }
};
