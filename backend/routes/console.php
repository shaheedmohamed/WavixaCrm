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

// Media rows that only carry CDN coords (media_meta) heal through the engine
// in the background — without this they sit as blank bubbles until a lucky
// lazy view. The command bounds each pass; the job caps retries per row.
Schedule::command('crm:resolve-pending-media')->everyMinute()->withoutOverlapping();

// Sends parked on 'sent' mean the peer never confirmed delivery — usually a
// diverged pairwise session the silent peer never retries. The watchdog
// resets the engine-side session records and resends once per conv (max 2
// heals per row, so an offline peer gets at most 2 extra copies); rows past
// --max-age get stamped failed so the board stops promising a delivery that
// never happened. --minutes=5 + every-minute scheduling = a stuck send heals
// within ~6 minutes, no manual intervention.
Schedule::command('whatsapp:heal-stuck-sends --minutes=5')->everyMinute()->withoutOverlapping();

// Status media is the disk's biggest leak (~3.4GB/day of contact stories the
// engine downloads eagerly, while the app only renders the last 30h). Every
// two days this prune deletes both the media file and the row for any status
// past the 48h retention window — without it the disk refills within weeks.
Schedule::command('crm:prune-status-media --hours=48')->cron('0 4 */2 * *')->withoutOverlapping();

// Temporary master uploads for multi-segment stories expire after 12h. The
// final segment normally removes them; this hourly sweep covers abandoned
// queues so a large video cannot leak on disk indefinitely.
Schedule::command('crm:prune-status-source-uploads')->hourly()->withoutOverlapping();
