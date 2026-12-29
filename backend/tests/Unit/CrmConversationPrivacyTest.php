<?php

namespace Tests\Unit;

use App\Models\User;
use App\Models\WhatsAppConversation;
use App\Services\CrmConversationPrivacy;
use Tests\TestCase;

class CrmConversationPrivacyTest extends TestCase
{
    public function test_permanent_clear_is_restricted_to_owner_and_admin_roles(): void
    {
        $this->assertTrue(CrmConversationPrivacy::canPermanentlyClear(new User(['crm_role' => 'owner'])));
        $this->assertTrue(CrmConversationPrivacy::canPermanentlyClear(new User(['crm_role' => 'admin'])));
        $this->assertFalse(CrmConversationPrivacy::canPermanentlyClear(new User(['crm_role' => 'agent'])));
        $this->assertFalse(CrmConversationPrivacy::canPermanentlyClear(new User(['crm_role' => null])));
    }

    public function test_cleared_thread_stays_inactive_until_post_watermark_traffic(): void
    {
        $conversation = new WhatsAppConversation([
            'cleared_at' => '2026-12-28 12:00:00.500000',
            'cleared_before' => '2026-12-28 12:00:01',
            'last_message_at' => null,
        ]);
        $this->assertTrue(CrmConversationPrivacy::isClearedInactive($conversation));

        $conversation->last_message_at = '2026-12-28 12:00:00';
        $this->assertTrue(CrmConversationPrivacy::isClearedInactive($conversation));

        $conversation->last_message_at = '2026-12-28 12:00:01';
        $this->assertFalse(CrmConversationPrivacy::isClearedInactive($conversation));
    }

    public function test_message_visibility_uses_both_row_creation_and_whatsapp_timestamp(): void
    {
        $conversation = new WhatsAppConversation([
            'cleared_at' => '2026-12-28 12:00:00.500000',
            'cleared_before' => '2026-12-28 12:00:01',
        ]);

        $this->assertTrue(CrmConversationPrivacy::messageHiddenByClear(
            $conversation,
            '2026-12-28 12:00:02',
            '2026-12-28 12:00:00',
        ));
        $this->assertTrue(CrmConversationPrivacy::messageHiddenByClear(
            $conversation,
            '2026-12-28 11:59:59',
            '2026-12-28 12:00:02',
        ));
        $this->assertFalse(CrmConversationPrivacy::messageHiddenByClear(
            $conversation,
            '2026-12-28 12:00:02',
            '2026-12-28 12:00:02',
        ));
    }
}
