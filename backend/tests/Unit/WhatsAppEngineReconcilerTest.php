<?php

namespace Tests\Unit;

use App\Services\WhatsAppEngineReconciler;
use PHPUnit\Framework\TestCase;

class WhatsAppEngineReconcilerTest extends TestCase
{
    public function test_post_write_connection_loss_is_ambiguous(): void
    {
        $this->assertSame('ambiguous', WhatsAppEngineReconciler::classifyError(504, 'SEND_AMBIGUOUS', 'Connection was lost'));
        $this->assertSame('ambiguous', WhatsAppEngineReconciler::classifyError(504, 'ENGINE_TIMEOUT', 'Query timed out'));
    }

    public function test_pre_send_session_down_is_transient(): void
    {
        $this->assertSame('transient', WhatsAppEngineReconciler::classifyError(
            503,
            'SESSION_NOT_CONNECTED',
            'Connection Closed'
        ));
        $this->assertSame('transient', WhatsAppEngineReconciler::classifyError(
            409,
            'SESSION_NOT_CONNECTED',
            'Session is not connected to WhatsApp (state: RECONNECTING) — pair a device first'
        ));
    }

    public function test_no_reachable_devices_stays_definite_for_queued_jobs(): void
    {
        $this->assertSame('definite', WhatsAppEngineReconciler::classifyError(
            422,
            'NO_REACHABLE_DEVICES',
            'No reachable devices for recipient 201000000000@s.whatsapp.net (queried 4 identity forms)'
        ));
    }
}
