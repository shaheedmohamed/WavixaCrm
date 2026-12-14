<?php

namespace App\Console\Commands;

use App\Models\CrmAlert;
use App\Models\CrmAlertPref;
use App\Models\User;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use App\Services\ExpoPushService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

/**
 * Manager watchdog — fires crm_alerts (+FCM pushes) when a conversation waits
 * too long unanswered, a device drops, an agent hits their chat cap, a
 * tripwire keyword lands, or the daily-report time arrives. One-minute
 * cadence; every check dedupes on a recent alert of the same key so nothing
 * spams.
 */
class CrmCheckAlerts extends Command
{
    protected $signature = 'crm:check-alerts';
    protected $description = 'Evaluate manager alert rules and push crm_alerts';

    private const WAIT_COOLDOWN_MIN = 30;
    private const DEVICE_COOLDOWN_MIN = 120;
    private const CAP_COOLDOWN_MIN = 240;
    private const MAX_ACTIVE_CHATS = 5;

    public function handle(): int
    {
        CrmAlertPref::where('enabled', true)->get()->each(function (CrmAlertPref $pref) {
            try {
                $this->runForOwner($pref);
            } catch (\Throwable $e) {
                Log::warning("crm:check-alerts owner {$pref->owner_id} failed: " . $e->getMessage());
            }
        });
        return self::SUCCESS;
    }

    private function runForOwner(CrmAlertPref $pref): void
    {
        $owner = User::find($pref->owner_id);
        if (!$owner) return;
        $sessionIds = WhatsAppSession::where('user_id', $owner->id)->pluck('id');

        if ($pref->alert_wait) {
            $this->checkWaiting($pref, $sessionIds);
        }
        if ($pref->alert_device_down) {
            $this->checkDevices($pref);
        }
        if ($pref->alert_agent_cap) {
            $this->checkCaps($pref, $owner);
        }
        $this->checkKeywords($pref, $sessionIds);
        $this->checkDeliveryHealth($pref, $sessionIds);
        $this->maybeDailyReport($pref, $sessionIds);
    }

    /**
     * Detect delivery degradation (e.g. protocol regression where CRM sends
     * stay stuck on 'sent' instead of reaching devices) or stuck queue jobs.
     */
    private function checkDeliveryHealth(CrmAlertPref $pref, $sessionIds): void
    {
        if ($sessionIds->isEmpty()) {
            return;
        }

        $windowStart = now()->subMinutes(30);
        $matureBefore = now()->subMinutes(2);

        $stats = WhatsAppMessage::whereIn('session_id', $sessionIds)
            ->where('direction', 'outgoing')
            ->where(function ($q) {
                $q->whereIn('origin', [
                    WhatsAppMessage::ORIGIN_CRM_HUMAN,
                    WhatsAppMessage::ORIGIN_CRM_BOT,
                    WhatsAppMessage::ORIGIN_CRM_API,
                    WhatsAppMessage::ORIGIN_CRM_CAMPAIGN,
                    WhatsAppMessage::ORIGIN_CRM_SCHEDULED,
                    WhatsAppMessage::ORIGIN_CRM_FORWARD,
                ])->orWhereNotNull('sent_by_user_id');
            })
            ->whereBetween('created_at', [$windowStart, $matureBefore])
            ->selectRaw("COUNT(*) as total, SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) as still_sent")
            ->first();

        $total = (int) ($stats->total ?? 0);
        $stillSent = (int) ($stats->still_sent ?? 0);
        if ($total >= 8 && ($stillSent / $total) >= 0.25 && !$this->recentlyAlerted($pref, 'delivery_degraded', 60)) {
            $pct = (int) round(($stillSent / $total) * 100);
            $this->fire(
                $pref,
                'delivery_degraded',
                "انخفاض في نسبة توصيل الرسايل ({$pct}% معلّقة)",
                "آخر 30 دقيقة: {$stillSent} من {$total} رسالة لسه على صح واحدة فقط بدون تأكيد وصول",
                ['total' => $total, 'still_sent' => $stillSent, 'pct' => $pct]
            );
        }

        $stuckProcessing = WhatsAppMessage::whereIn('session_id', $sessionIds)
            ->where('direction', 'outgoing')
            ->where(function ($q) {
                $q->where(function ($q1) {
                    $q1->where('status', WhatsAppMessage::STATUS_PROCESSING)
                        ->where('processed_at', '<', now()->subMinutes(5));
                })->orWhere(function ($q2) {
                    $q2->where('status', WhatsAppMessage::STATUS_AMBIGUOUS)
                        ->where('updated_at', '<', now()->subMinutes(3));
                });
            })
            ->count();

        if ($stuckProcessing > 0 && !$this->recentlyAlerted($pref, 'queue_stuck', 60)) {
            $this->fire(
                $pref,
                'queue_stuck',
                "تنبيه: {$stuckProcessing} رسالة معلقة في الطابور",
                "يوجد {$stuckProcessing} رسالة في حالة processing/ambiguous تحتاج متابعة",
                ['count' => $stuckProcessing]
            );
        }
    }

    private function fire(CrmAlertPref $pref, string $type, string $title, string $body, array $meta = [], ?int $convId = null, ?int $sessionId = null): void
    {
        $alert = CrmAlert::create([
            'owner_id' => $pref->owner_id,
            'type' => $type,
            'conversation_id' => $convId,
            'session_id' => $sessionId,
            'title' => $title,
            'body' => $body,
            'meta' => $meta,
        ]);
        // A chat the owner muted stays silent everywhere — record the alert
        // row (it shows in-app) but skip the push, same "يسكت خالص" rule as
        // message notifications.
        $muted = $convId && ($jid = \DB::table('whatsapp_conversations')->where('id', $convId)->value('contact_jid'))
            && \DB::table('crm_conversation_mutes as m')
            ->join('whatsapp_conversations as mc', 'mc.id', '=', 'm.conversation_id')
            ->where('mc.contact_jid', $jid)
            ->where('m.user_id', $pref->owner_id)
            ->where(fn ($q) => $q->whereNull('m.muted_until')->orWhere('m.muted_until', '>', now()))
            ->exists();
        if (!$muted) {
            ExpoPushService::sendDataPush($pref->owner_id, [
                'type' => 'manager.alert',
                'alert_id' => (string) $alert->id,
                'alert_type' => $type,
                'title' => $title,
                'body' => $body,
                'conversation_id' => (string) ($convId ?? ''),
                'chat_jid' => (string) ($jid ?? ''),
            ], [
                // OS-posted copy so the alert survives a killed headless task;
                // the app dedupes it by tag when it renders the rich card.
                'title' => $title,
                'body' => $body,
                'tag' => 'mgr_' . $alert->id,
                'channel_id' => 'wavixa_manager',
            ]);
        }
    }

    private function recentlyAlerted(CrmAlertPref $pref, string $type, int $cooldownMin, ?int $convId = null, ?int $sessionId = null): bool
    {
        return CrmAlert::where('owner_id', $pref->owner_id)
            ->where('type', $type)
            ->when($convId, fn ($q) => $q->where('conversation_id', $convId))
            ->when($sessionId, fn ($q) => $q->where('session_id', $sessionId))
            ->where('created_at', '>=', now()->subMinutes($cooldownMin))
            ->exists();
    }

    /** Unanswered chats: last message is incoming, open, not snoozed, older
     *  than the configured threshold. Re-nags every cooldown while it waits. */
    private function checkWaiting(CrmAlertPref $pref, $sessionIds): void
    {
        WhatsAppConversation::whereIn('session_id', $sessionIds)
            ->whereNull('resolved_at')
            ->where('last_message_direction', 'incoming')
            ->where('last_message_at', '<=', now()->subMinutes((int) $pref->wait_minutes))
            ->where(fn ($q) => $q->whereNull('snoozed_until')->orWhere('snoozed_until', '<=', now()))
            ->orderBy('last_message_at')
            ->limit(10)
            ->get(['id', 'contact_name', 'contact_phone', 'contact_jid', 'last_message', 'last_message_at', 'assigned_agent_id'])
            ->each(function ($conv) use ($pref) {
                if ($this->recentlyAlerted($pref, 'wait_timeout', self::WAIT_COOLDOWN_MIN, $conv->id)) {
                    return;
                }
                $name = $conv->contact_name ?: ($conv->contact_phone ? '+' . $conv->contact_phone : 'عميل');
                $mins = max(1, (int) now()->diffInMinutes($conv->last_message_at));
                $this->fire(
                    $pref,
                    'wait_timeout',
                    "محادثة مستنية {$mins} دقيقة",
                    "{$name} بعت ومحدش رد لسه — {$conv->last_message}",
                    ['waiting_minutes' => $mins],
                    $conv->id
                );
            });
    }

    /** A session that was recently active and is now down. 20-minute
     *  liveness window keeps ancient dead devices silent on first deploy. */
    private function checkDevices(CrmAlertPref $pref): void
    {
        WhatsAppSession::where('user_id', $pref->owner_id)
            ->where('status', '!=', 'connected')
            ->where('last_activity_at', '>=', now()->subMinutes(20))
            ->get(['id', 'device_name', 'phone_number', 'status'])
            ->each(function ($s) use ($pref) {
                if ($this->recentlyAlerted($pref, 'device_down', self::DEVICE_COOLDOWN_MIN, null, $s->id)) {
                    return;
                }
                $this->fire(
                    $pref,
                    'device_down',
                    'جهاز واتساب قطع',
                    ($s->device_name ?: 'جهاز') . ($s->phone_number ? " (+{$s->phone_number})" : '') . " — الحالة: {$s->status}",
                    [],
                    null,
                    $s->id
                );
            });
    }

    /** Agent at their open-chat cap — once per agent per cooldown. */
    private function checkCaps(CrmAlertPref $pref, User $owner): void
    {
        $agents = User::where('crm_parent_id', $owner->id)
            ->where('status', 'active')
            ->get(['id', 'name', 'max_active_chats']);
        $openCounts = WhatsAppConversation::whereIn('assigned_agent_id', $agents->pluck('id'))
            ->whereNull('resolved_at')
            ->selectRaw('assigned_agent_id, COUNT(*) AS c')
            ->groupBy('assigned_agent_id')
            ->pluck('c', 'assigned_agent_id');

        foreach ($agents as $a) {
            $cap = $a->max_active_chats ?: self::MAX_ACTIVE_CHATS;
            $open = (int) ($openCounts[$a->id] ?? 0);
            if ($open < $cap) continue;
            if ($this->recentlyAlerted($pref, 'agent_cap', self::CAP_COOLDOWN_MIN, null, $a->id)) {
                continue;
            }
            $this->fire(
                $pref,
                'agent_cap',
                "{$a->name} وصل لأقصى عدد محادثات",
                "عنده {$open} محادثة مفتوحة من {$cap} — فك شغله أو وزّع على زمايله",
                ['agent_id' => $a->id, 'open' => $open, 'cap' => $cap],
                null,
                $a->id
            );
        }
    }

    /** Keyword tripwire on incoming bodies — deduped per message_id. */
    private function checkKeywords(CrmAlertPref $pref, $sessionIds): void
    {
        $keywords = collect($pref->keywords ?? [])->map(fn ($k) => trim((string) $k))->filter()->values();
        if ($keywords->isEmpty() || $sessionIds->isEmpty()) return;

        $msgs = WhatsAppMessage::whereIn('session_id', $sessionIds)
            ->where('direction', 'incoming')
            ->where('created_at', '>=', now()->subSeconds(75))
            ->whereNotNull('message')
            ->latest('id')
            ->limit(25)
            ->get(['id', 'conversation_id', 'session_id', 'message', 'sender_name', 'from']);

        foreach ($msgs as $m) {
            $hit = $keywords->first(fn ($k) => mb_stripos((string) $m->message, $k) !== false);
            if (!$hit) continue;
            if (CrmAlert::where('owner_id', $pref->owner_id)->where('type', 'keyword')
                ->where('meta->message_id', $m->id)->exists()) {
                continue;
            }
            $convName = WhatsAppConversation::where('id', $m->conversation_id)
                ->value('contact_name');
            $this->fire(
                $pref,
                'keyword',
                "كلمة مفتاحية: {$hit}",
                ($m->sender_name ?: ($convName ?: 'عميل')) . " كتب: " . mb_substr((string) $m->message, 0, 140),
                ['keyword' => $hit, 'message_id' => $m->id],
                $m->conversation_id
            );
        }
    }

    /** Daily summary push at the configured HH:MM — once a day. */
    private function maybeDailyReport(CrmAlertPref $pref, $sessionIds): void
    {
        if (!$pref->daily_report_at || $pref->daily_report_at !== now()->format('H:i')) {
            return;
        }
        if (CrmAlert::where('owner_id', $pref->owner_id)
            ->where('type', 'daily_report')
            ->whereDate('created_at', today())->exists()) {
            return;
        }

        $sent = WhatsAppMessage::whereIn('session_id', $sessionIds)->where('direction', 'outgoing')->whereDate('created_at', today())->count();
        $received = WhatsAppMessage::whereIn('session_id', $sessionIds)->where('direction', 'incoming')->whereDate('created_at', today())->count();
        $resolved = WhatsAppConversation::whereIn('session_id', $sessionIds)->whereDate('resolved_at', today())->count();
        $open = WhatsAppConversation::whereIn('session_id', $sessionIds)->whereNull('resolved_at')->count();

        $this->fire(
            $pref,
            'daily_report',
            'تقرير نهاية اليوم',
            "اليوم: {$received} رسالة واردة، {$sent} صادرة، {$resolved} محادثة اتقفلت، {$open} لسه مفتوحة",
            ['sent' => $sent, 'received' => $received, 'resolved' => $resolved, 'open' => $open]
        );
    }
}
