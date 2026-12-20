<?php

namespace App\Services;

use Carbon\CarbonImmutable;

/**
 * Time-window logic for WhatsApp auto replies.
 *
 * Laravel runs in UTC on this server, while business hours are always meant
 * in the account owner's local timezone. Keep the comparison here so the
 * webhook does not silently answer two hours early/late.
 */
class AutoReplySchedule
{
    public static function timezone(?string $timezone): string
    {
        $timezone = trim((string) $timezone);
        if ($timezone !== '' && in_array($timezone, timezone_identifiers_list(), true)) {
            return $timezone;
        }
        return config('app.timezone') ?: 'UTC';
    }

    /**
     * Supports overnight ranges: 09:00→02:00 means inside work hours from
     * 9am until midnight and again from midnight until 2am.
     */
    public static function isWithinWorkHours(
        string $from,
        string $to,
        string $timezone,
        ?CarbonImmutable $now = null
    ): bool {
        $tz = self::timezone($timezone);
        $now = ($now ?: CarbonImmutable::now($tz))->setTimezone($tz);
        $current = $now->format('H:i');
        if ($from <= $to) {
            return $current >= $from && $current < $to;
        }
        return $current >= $from || $current < $to;
    }

    /**
     * Seconds until the next start of work hours. An outside-hours auto
     * reply uses this as its per-window cooldown, so a customer gets one
     * polite overnight reply rather than the same paragraph after every
     * message in a burst — while still getting it again on the next night.
     */
    public static function secondsUntilWorkHoursStart(
        string $from,
        string $timezone,
        ?CarbonImmutable $now = null
    ): int {
        $tz = self::timezone($timezone);
        $now = ($now ?: CarbonImmutable::now($tz))->setTimezone($tz);
        [$hour, $minute] = array_pad(explode(':', $from), 2, '0');
        $start = $now->setTime((int) $hour, (int) $minute, 0);
        if ($start->getTimestamp() <= $now->getTimestamp()) {
            $start = $start->addDay();
        }
        return max(60, $start->getTimestamp() - $now->getTimestamp());
    }
}
