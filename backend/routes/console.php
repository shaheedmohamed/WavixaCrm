<?php

use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Schedule::command('backup:database')->dailyAt('02:00');

// Safety net: keep whatsapp_sessions in sync with the node service so OTP
// messages are never routed to a device that is no longer connected.
Schedule::command('whatsapp:sync-sessions')->everyMinute()->withoutOverlapping();

// Agent-scheduled WhatsApp messages parked for later — fire the due batch
// each minute (the command itself bounds to 50 sends per pass).
Schedule::command('crm:send-scheduled')->everyMinute()->withoutOverlapping();

// Manager watchdog — unanswered-chat / device-down / agent-cap / keyword /
// daily-report alerts. Dedupes on recent crm_alerts rows so nothing spams.
Schedule::command('crm:check-alerts')->everyMinute()->withoutOverlapping();

// Mirror the store catalog for every enabled seller bot — the store's `q`
// search is a strict phrase match, so a synced local copy is what keeps
// "مش موجود" replies honest and new products sellable.
Schedule::command('crm:sync-bot-catalog')->everyFifteenMinutes()->withoutOverlapping();
