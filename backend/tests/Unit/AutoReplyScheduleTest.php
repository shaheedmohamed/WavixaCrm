<?php

namespace Tests\Unit;

use App\Services\AutoReplySchedule;
use Carbon\CarbonImmutable;
use Tests\TestCase;

class AutoReplyScheduleTest extends TestCase
{
    public function test_overnight_work_hours_match_the_cairo_delivery_window(): void
    {
        $tz = 'Africa/Cairo';

        $this->assertTrue(AutoReplySchedule::isWithinWorkHours(
            '09:00',
            '02:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 10:00:00', $tz)
        ));
        $this->assertTrue(AutoReplySchedule::isWithinWorkHours(
            '09:00',
            '02:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 01:00:00', $tz)
        ));
        $this->assertFalse(AutoReplySchedule::isWithinWorkHours(
            '09:00',
            '02:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 02:00:00', $tz)
        ));
        $this->assertFalse(AutoReplySchedule::isWithinWorkHours(
            '09:00',
            '02:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 08:59:00', $tz)
        ));
        $this->assertTrue(AutoReplySchedule::isWithinWorkHours(
            '09:00',
            '02:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 09:00:00', $tz)
        ));
    }

    public function test_outside_hours_cooldown_expires_at_the_next_workday_start(): void
    {
        $tz = 'Africa/Cairo';

        $this->assertSame(6 * 3600, AutoReplySchedule::secondsUntilWorkHoursStart(
            '09:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 03:00:00', $tz)
        ));
        $this->assertSame(10 * 3600, AutoReplySchedule::secondsUntilWorkHoursStart(
            '09:00',
            $tz,
            CarbonImmutable::parse('2026-12-20 23:00:00', $tz)
        ));
    }

    public function test_invalid_timezone_falls_back_to_application_timezone(): void
    {
        $this->assertSame(config('app.timezone'), AutoReplySchedule::timezone('Invalid/Zone'));
    }
}
