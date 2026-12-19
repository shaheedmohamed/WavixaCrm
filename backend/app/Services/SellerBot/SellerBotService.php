<?php

namespace App\Services\SellerBot;

use App\Jobs\SendWhatsAppMessageJob;
use App\Models\SellerBotCoachMessage;
use App\Models\SellerBotConversation;
use App\Models\SellerBotKnowledge;
use App\Models\SellerBotLog;
use App\Models\SellerBotOrder;
use App\Models\SellerBotProduct;
use App\Models\SellerBotSetting;
use App\Models\User;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use App\Services\ExpoPushService;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * «البياع» — Trendat sales bot.
 *
 * Reply pipeline per incoming message:
 *   1. honor human-handoff windows & anti-ban rate/own-device guards
 *   2. button taps & unambiguous confirm/cancel texts resolve pending orders
 *   3. build chronological, speaker-attributed chat context (with reply_to_id + older anchors)
 *   4. load synced catalog & high-precision focused products (never noisy description hits)
 *   5. inject authoritative shipping/bundle math + full knowledge policies
 *   6. OpenRouter JSON turn → reply + memory + collected fields + order_ready/handoff_needed
 *   7. askConfirmation validates mobile, normalizes governorate, quotes live store, sends buttons
 */
class SellerBotService
{
    /**
     * Handoff pauses queued by notifyHandoffNeeded, keyed by conversation
     * id. Applied by flushHandoffPause AFTER the turn's reply is sent —
     * setting ai_disabled_until immediately made sendText suppress the
     * very «خدمة العملاء هتكلمك» reply it announced.
     */
    private array $pendingHandoffPause = [];

    public function __construct(private SellerStoreClientFactory $stores)
    {
    }

    // ------------------------------------------------------------------
    // Stop / Resume & Device Guards
    // ------------------------------------------------------------------

    /**
     * Explicit owner/agent stop commands («يوقف / stop / سيبه / 🛑»).
     */
    public static function isBotStopText(string $body): bool
    {
        $t = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if ($t === '') {
            return false;
        }
        if (str_contains($t, '🛑') || str_contains($t, '⛔')) {
            return true;
        }
        return (bool) preg_match(
            '/\bstop\b|(?<![\p{L}])(يوقف|يوقفوا|اوقف|اوقفوا|ايقاف|وقف|وقفوا|قف|سيبه|سيبوه|اسيبه|اسيبوه|اتركه|اتركوه|خليه بالامر|خلوه بالامر|اصمت|اسكت|سكت|بلاش)(?![\p{L}])/u',
            $t
        );
    }

    /**
     * Owner/agent resume commands («اشتغل / resume / كمّل»).
     */
    public static function isBotResumeText(string $body): bool
    {
        $t = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if ($t === '') {
            return false;
        }
        return (bool) preg_match(
            '/\b(resume|continue|go)\b|(?<![\p{L}])(اشتغل|اشتغلي|اشتغلوا|اشتغال|رجّع البوت|رجع البوت|ارجع البوت|كمل|كمّل|كملوا|استئناف|استناف)(?![\p{L}])/u',
            $t
        );
    }

    /**
     * Customer-side opt-out — stricter than owner stop so shopping phrases
     * like «بلاش العرض ده هات قطعة واحدة» never mute the bot mid-order.
     */
    public static function isCustomerStopText(string $body): bool
    {
        $t = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if ($t === '') {
            return false;
        }
        if (str_contains($t, '🛑') || str_contains($t, '⛔')) {
            return true;
        }
        if (preg_match('/\bstop\b|(?<![\p{L}])(اسكت|اصمت|متردش|ما تردش|لا ترد|وقف البوت|اوقف البوت|ايقاف البوت|بلاش بوت|بلاش رد)(?![\p{L}])/u', $t)) {
            return true;
        }
        // Standalone «بلاش» or «وقف» only when it is the entire short message.
        $words = preg_split('/\s+/u', trim($t), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        return count($words) <= 2 && (bool) preg_match('/^(بلاش|وقف|قف|خلاص بلاش|لا بلاش|سيبني|سيبنا)$/u', trim($t));
    }

    /**
     * Customer-side resume — explicit bot-wake words only (never bare «كمل»
     * which happens mid-chat with human agents).
     */
    public static function isCustomerResumeText(string $body): bool
    {
        $t = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if ($t === '') {
            return false;
        }
        return (bool) preg_match(
            '/\bresume\b|(?<![\p{L}])(اشتغل|اشتغلي|رجّع البوت|رجع البوت|ارجع البوت|شغل البوت)(?![\p{L}])/u',
            $t
        );
    }

    /**
     * True when the conversation's contact is one of the CRM's own WhatsApp
     * numbers (excluding guard_exempt_phones). Prevents bot↔bot ping-pong.
     */
    public static function isOwnDevice(WhatsAppSession $session, WhatsAppConversation $conversation, ?SellerBotSetting $settings = null): bool
    {
        $jid = (string) $conversation->contact_jid;
        if (str_ends_with($jid, '@lid')) {
            return false;
        }
        $contactDigits = preg_replace('/\D/', '', $jid);
        if (strlen($contactDigits) < 10) {
            return false;
        }
        if ($settings && self::isExemptContact($settings, $contactDigits)) {
            return false;
        }
        return WhatsAppSession::whereNotNull('phone_number')
            ->get(['phone_number'])
            ->contains(fn ($s) => str_ends_with($contactDigits, (string) $s->phone_number)
                || str_ends_with((string) $s->phone_number, $contactDigits));
    }

    /**
     * The handoff notify target (owner_notify_phone) is STAFF, not a
     * customer — it only ever receives «محتاج تدخل بشري» pings. If it
     * texts the store, the bot must never sell back to it.
     */
    public static function isStaffNotifyPhone(?SellerBotSetting $settings, string $peer): bool
    {
        $notify = preg_replace('/\D/', '', (string) ($settings?->owner_notify_phone ?? ''));
        if (strlen($notify) < 8) {
            return false;
        }
        $peer = preg_replace('/\D/', '', $peer);
        return $peer !== '' && (str_ends_with($peer, $notify) || str_ends_with($notify, $peer));
    }

    public static function isExemptContact(SellerBotSetting $settings, string $contactDigits): bool
    {
        foreach ((array) ($settings->guard_exempt_phones ?? []) as $exempt) {
            $exemptDigits = preg_replace('/\D/', '', (string) $exempt);
            if ($exemptDigits !== '' && str_ends_with($contactDigits, $exemptDigits)) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------
    // Incoming customer message
    // ------------------------------------------------------------------

    public function handleIncoming(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        WhatsAppMessage $incoming,
        ?array $button = null,
    ): void {
        $conversation->refresh();

        if (self::isOwnDevice($session, $conversation, $settings)) {
            return;
        }

        if ($conversation->ai_disabled_until && $conversation->ai_disabled_until->isFuture()) {
            $this->log($settings, $conversation, $incoming, 'handoff', 'رد بشري نشط — البوت صامت');
            return;
        }

        try {
            $this->runIncomingTurn($settings, $session, $conversation, $incoming, $button);
        } finally {
            $this->flushHandoffPause($conversation);
        }
    }

    /**
     * The actual turn body — split out so handleIncoming can apply the
     * handoff pause queued during the turn AFTER its reply is sent.
     */
    private function runIncomingTurn(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        WhatsAppMessage $incoming,
        ?array $button = null,
    ): void {
        // Anti-loop governors — backstops only, high enough that real chats
        // never hit them but a runaway loop still gets caught.
        $contactDigits = preg_replace('/\D/', '', (string) $conversation->contact_jid);
        $exemptChat = self::isExemptContact($settings, $contactDigits);
        $recentReplies = SellerBotLog::where('conversation_id', $conversation->id)
            ->where('event', 'ai_reply')
            ->where('created_at', '>=', now()->subHour())
            ->count();
        if (!$exemptChat && $recentReplies >= 200) {
            $this->log($settings, $conversation, $incoming, 'rate_limited', 'سقف 200 رد/ساعة على الشات — هدوء إجباري مضاد للحظر');
            return;
        }
        if (SellerBotLog::where('session_id', $settings->session_id)
            ->where('event', 'ai_reply')
            ->where('created_at', '>=', now()->subHour())
            ->count() >= 2000) {
            $this->log($settings, $conversation, $incoming, 'rate_limited_session', 'سقف 2000 رد/ساعة للحساب — هدوء إجباري');
            return;
        }

        $state = SellerBotConversation::firstOrCreate(
            [
                'session_id' => $session->id,
                'whatsapp_conversation_id' => $conversation->id,
            ],
            ['user_id' => $settings->user_id, 'state' => SellerBotConversation::STATE_IDLE, 'collected' => [], 'memory' => []]
        );
        $state->update(['last_message_at' => now()]);

        // 1) A button tap always wins over free text.
        $buttonId = trim((string) ($button['id'] ?? ''));
        if ($buttonId !== '') {
            $this->handleButtonTap($settings, $session, $conversation, $state, $incoming, $buttonId);
            return;
        }

        $body = trim((string) ($incoming->message ?? ''));
        if ($body === '' && $incoming->message_type === 'location' && $incoming->latitude !== null && $incoming->longitude !== null) {
            $body = "[العميل بعت موقعه على الخريطة: {$incoming->latitude}, {$incoming->longitude}]";
        }
        if ($body === '') {
            $this->log($settings, $conversation, $incoming, 'skipped', 'رسالة بدون نص (وسائط/غيرها)');
            return;
        }

        // 2) While an order awaits confirmation, ONLY clear, unambiguous
        //    confirm/cancel phrases trigger the fast path — anything with a
        //    question or modification («تمام بس غير العنوان» / «بس هو كويس؟»)
        //    goes through the AI turn so nothing gets confirmed wrongly!
        if ($state->state === SellerBotConversation::STATE_AWAITING_CONFIRMATION) {
            $order = $state->activeOrder;
            if ($order && $order->status === SellerBotOrder::STATUS_PENDING) {
                if ($this->isUnambiguousCancelText($body)) {
                    $this->startNegotiation($settings, $session, $conversation, $state, $order, $incoming);
                    return;
                }
                if ($this->isUnambiguousConfirmText($body)) {
                    $this->confirmOrder($settings, $session, $conversation, $state, $order);
                    return;
                }
            }
        }

        $this->runSellerTurn($settings, $session, $conversation, $state, $body, $incoming);
    }

    /**
     * One full AI sales turn: context → catalog → quote → AI → maybe buttons.
     */
    private function runSellerTurn(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        string $body,
        ?WhatsAppMessage $incoming,
        ?string $systemNote = null,
        ?string $forcedProductId = null,
    ): void {
        // 1) Rich chronological context with speaker attribution, reply_to_id & older anchors.
        [$contextRows, $olderAnchorsNote, $recentStoreFollowup, $quotedTexts] = $this->buildConversationContext(
            $settings,
            $conversation,
            $incoming,
            $body
        );

        // 2) Synced full catalog (fast local DB; refreshes automatically if stale > 20m).
        $catalog = $this->loadCatalog($settings);
        $catalogById = collect($catalog)->keyBy(fn ($p) => (string) ($p['id'] ?? ''));

        // 3) Resolve focused products without polluting unrelated chats.
        $memory = is_array($state->memory) ? $state->memory : [];
        $focusedProducts = [];
        $topTied = 0;

        // 3a) Explicit forced product (e.g. upsell button pick).
        if ($forcedProductId !== null && $catalogById->has((string) $forcedProductId)) {
            $focusedProducts = [$catalogById->get((string) $forcedProductId)];
        }

        // 3b) CTWA ad card carries exact landing URL / title.
        $ad = is_array($incoming?->payload ?? null) ? ($incoming->payload['ad'] ?? null) : null;
        if (is_array($ad)) {
            $adProduct = $this->resolveAdProduct($catalog, $ad);
            if ($adProduct) {
                $aid = (string) ($adProduct['id'] ?? '');
                $focusedProducts = array_values(array_merge(
                    [$adProduct],
                    collect($focusedProducts)->reject(fn ($p) => (string) ($p['id'] ?? '') === $aid)->all()
                ));
                $adHint = 'العميل ضغط على إعلان المنتج «' . ($adProduct['name'] ?? '') . '» — هو جاي يسأل عنه بالظبط، افتح بيه على طول متسألوش يعني إيه.';
                $systemNote = trim(($systemNote ? $systemNote . ' ' : '') . $adHint);
                $this->log($settings, $conversation, $incoming, 'ad_click', 'إعلان → ' . ($adProduct['name'] ?? '?'));
            } else {
                $this->log($settings, $conversation, $incoming, 'ad_click_unmatched', 'إعلان بدون منتج متطابق: ' . mb_substr(json_encode($ad, JSON_UNESCAPED_UNICODE), 0, 200));
            }
        }

        // 3c) Direct high-precision catalog match on customer's current text (+ quoted message if any).
        $searchText = $body;
        if ($incoming && !empty($quotedTexts[$incoming->reply_to_id ?? ''])) {
            $searchText .= ' ' . $quotedTexts[$incoming->reply_to_id];
        }
        $directHits = $this->matchCatalogProducts($catalog, $searchText, 5, $topTied);

        if ($directHits) {
            foreach ($directHits as $dh) {
                $did = (string) ($dh['id'] ?? '');
                if ($did !== '' && !collect($focusedProducts)->contains(fn ($p) => (string) ($p['id'] ?? '') === $did)) {
                    $focusedProducts[] = $dh;
                }
            }
            if ($topTied >= 2 && count($directHits) >= 2) {
                $names = collect($directHits)->take(4)->pluck('name')->implode(' / ');
                $systemNote = trim(($systemNote ? $systemNote . ' ' : '')
                    . "سؤال العميل يطابق أكتر من منتج ({$names}). اعرضهم بأسعارهم وخليه يختار أنهي واحد، متختارش مكانه.");
            }
        }

        // 3d) Merge persistent focused memory from earlier turns (prevents topic drift!).
        $rememberedIds = array_values(array_unique(array_filter(array_map(
            'strval',
            (array) ($memory['focused_product_ids'] ?? [])
        ))));
        if (!$rememberedIds && !empty($state->last_products) && empty($memory['mode'])) {
            // Backward compatibility for pre-migration rows only if reasonable size.
            $rememberedIds = collect($state->last_products)->take(2)->pluck('id')->filter()->map('strval')->all();
        }
        foreach ($rememberedIds as $rid) {
            $rp = $catalogById->get($rid);
            if ($rp && !collect($focusedProducts)->contains(fn ($p) => (string) ($p['id'] ?? '') === $rid)) {
                $focusedProducts[] = $rp;
            }
        }

        // 3e) If bot is entering an existing thread (started by human/customer earlier)
        //     with no remembered products yet, scan the last 4 messages ONLY with strict
        //     specific-noun threshold (ignores «تمام» / «سوق» / «مستخدم»!).
        if (!$focusedProducts) {
            $recentLines = collect($contextRows)->take(-5)->map(fn ($r) => (string) ($r['raw_text'] ?? ''))->implode(' ');
            $threadTied = 0;
            $threadHits = $this->matchCatalogProducts($catalog, $recentLines, 3, $threadTied, 2.5);
            foreach ($threadHits as $th) {
                $focusedProducts[] = $th;
            }
        }

        $focusedProducts = array_slice(array_values($focusedProducts), 0, 5);

        // 4) Knowledge base: always load enabled policies/facts/tactics + matching faq/product.
        $knowledge = $this->loadRelevantKnowledge($settings->user_id, $body . ' ' . collect($focusedProducts)->pluck('name')->implode(' '));

        // 5) Detect governorate & pre-compute authoritative store quote block.
        $collected = $state->collected ?? [];
        $detectedAddress = $this->detectAddressForQuote($collected['address'] ?? null, $body, $contextRows);
        $activeItemsForQuote = $memory['active_items'] ?? [];
        if ($directHits && $activeItemsForQuote) {
            $hitIds = collect($directHits)->pluck('id')->filter()->map('strval')->all();
            $activeIds = collect($activeItemsForQuote)->pluck('product_id')->filter()->map('strval')->all();
            if ($activeIds && !array_intersect($hitIds, $activeIds)) {
                $activeItemsForQuote = [];
            }
        }
        $quoteNote = $this->buildQuoteContext(
            $settings,
            $focusedProducts,
            $activeItemsForQuote,
            $detectedAddress
        );

        // Anti-hallucination signal: is there ANY legitimate basis for naming a
        // product this turn? (focused hits, ad resolution, active items, or the
        // customer's own text overlapping a catalog name). Without it the model
        // may still grab a random product from the index and pitch it.
        $hasProductSignal = !empty($focusedProducts)
            || !empty($activeItemsForQuote)
            || !empty($ad)
            || $this->textHasCatalogSignal($searchText, $catalog);

        $this->setTyping($session, $conversation->contact_jid, true);

        try {
            $result = $this->generate(
                $settings,
                $conversation,
                $state,
                $body,
                $knowledge,
                $focusedProducts,
                $catalog,
                $contextRows,
                $olderAnchorsNote,
                $recentStoreFollowup,
                $quoteNote,
                $systemNote
            );
        } catch (\Throwable $e) {
            $this->setTyping($session, $conversation->contact_jid, false);
            $this->log($settings, $conversation, $incoming, 'error', 'فشل توليد الرد: ' . $e->getMessage());
            $this->sendAiDownFallback($settings, $session, $conversation);
            return;
        }

        $cleanReply = $this->cleanReply((string) ($result['reply'] ?? ''));

        // Anti-hallucination guard — customer never mentioned any product and
        // nothing legit is in focus, yet the model attached one anyway. One
        // corrective retry; if that also leaks a product, fall back to a
        // product-free reply. Always strip the invented ids so memory,
        // last_products and order_ready aren't poisoned downstream.
        if (!$hasProductSignal && ($this->resultNamesProduct($result, $cleanReply, $catalog))) {
            $strippedIds = array_values(array_unique(array_filter(array_merge(
                array_map('strval', (array) ($result['focused_product_ids'] ?? [])),
                collect((array) ($result['items'] ?? []))->pluck('product_id')->map('strval')->all()
            ))));
            $fixed = null;
            try {
                $retry = $this->generate(
                    $settings,
                    $conversation,
                    $state,
                    $body,
                    $knowledge,
                    [],
                    $catalog,
                    $contextRows,
                    $olderAnchorsNote,
                    $recentStoreFollowup,
                    $quoteNote,
                    'تصحيح إلزامي على ردك السابق: العميل لم يذكر أي منتج في رسايله إطلاقاً — ممنوع نهائياً تسمي أو تقترح منتج معين في ردك، وممنوع تحط focused_product_ids أو items أو order_ready=true. جاوب على سؤاله العام فقط ولو محتاج تعرف المنتج اسأله بذوق اسمه أو وصفه.'
                );
                $retryReply = $this->cleanReply((string) ($retry['reply'] ?? ''));
                if ($retryReply !== '' && !$this->resultNamesProduct($retry, $retryReply, $catalog)) {
                    $fixed = $retry;
                    $cleanReply = $retryReply;
                }
            } catch (\Throwable $ignored) {
            }
            if ($fixed) {
                $result = $fixed;
            } else {
                $result['focused_product_ids'] = [];
                $result['items'] = [];
                $result['order_ready'] = false;
                $result['total'] = 0;
                // Model went off-script twice — hand it to a human: the
                // reply promises the handoff, notifyHandoffNeeded pings
                // the ops line, and the queued pause lets them step in.
                $result['handoff_needed'] = true;
                $cleanReply = 'لحظة يا فندم 🙏 هحوّل استفسارك لخدمة العملاء ترد عليك بأدق التفاصيل في أقرب وقت.';
            }
            $this->log(
                $settings,
                $conversation,
                $incoming,
                'hallucination_guard',
                'الموديل لزّق منتج ' . implode(',', $strippedIds ?: ['?']) . ' من غير ما العميل يذكره — ' . ($fixed ? 'اتعمل retry ونضّف' : 'اتستبدل برد عام')
            );
        }

        $this->log(
            $settings,
            $conversation,
            $incoming,
            'ai_reply',
            mb_substr($cleanReply, 0, 500),
            $result['model'] ?? null,
            $result['tokens_in'] ?? null,
            $result['tokens_out'] ?? null,
        );

        // Merge newly collected customer fields.
        $changed = false;
        foreach (($result['collected'] ?? []) as $k => $v) {
            if ($v === null && $k === 'notes' && array_key_exists('notes', $collected)) {
                unset($collected['notes']);
                $changed = true;
                continue;
            }
            $v = is_string($v) ? trim($v) : $v;
            if ($v !== null && $v !== '' && ($collected[$k] ?? null) !== $v) {
                $collected[$k] = $v;
                $changed = true;
            }
        }
        if ($changed) {
            $state->update(['collected' => $collected]);
        }

        // Persist structured conversation memory so future turns stay locked on topic.
        $newFocusedIds = [];
        foreach ((array) ($result['focused_product_ids'] ?? []) as $fid) {
            $fidStr = (string) $fid;
            if ($fidStr !== '' && $catalogById->has($fidStr)) {
                $newFocusedIds[] = $fidStr;
            }
        }
        foreach (($result['items'] ?? []) as $it) {
            $pidStr = (string) ($it['product_id'] ?? '');
            if ($pidStr !== '' && $catalogById->has($pidStr) && !in_array($pidStr, $newFocusedIds, true)) {
                $newFocusedIds[] = $pidStr;
            }
        }
        $mode = (string) ($result['mode'] ?? ($memory['mode'] ?? 'idle'));
        if (!$newFocusedIds && !in_array($mode, ['existing_order_followup', 'out_of_scope', 'greeting'], true)) {
            $newFocusedIds = collect($focusedProducts)->pluck('id')->filter()->map('strval')->take(3)->all();
        }
        $newFocusedIds = array_values(array_slice(array_unique($newFocusedIds), 0, 4));

        $updatedLastProducts = collect($newFocusedIds)
            ->map(fn ($id) => $catalogById->get($id))
            ->filter()
            ->map(fn ($p) => array_intersect_key($p, array_flip(['id', 'name', 'price', 'old_price', 'stock', 'shipping_fee', 'offers', 'category'])))
            ->values()
            ->all();

        $memory['mode'] = $mode;
        $memory['focused_product_ids'] = $newFocusedIds;
        if (!empty($result['items'])) {
            $memory['active_items'] = $result['items'];
        } elseif (in_array($mode, ['greeting', 'out_of_scope', 'existing_order_followup'], true)) {
            $memory['active_items'] = [];
        }
        if (!empty($result['topic_summary'])) {
            $memory['topic_summary'] = mb_substr(trim((string) $result['topic_summary']), 0, 240);
        }

        $state->update([
            'memory' => $memory,
            'last_products' => $updatedLastProducts ?: null,
        ]);

        // Notify owner/agents if the bot flagged an existing-order or human handoff case.
        if (!empty($result['handoff_needed'])) {
            $this->notifyHandoffNeeded($settings, $conversation, $incoming, $memory['topic_summary'] ?? $body);
        }

        // 6) Order ready check + confirmation buttons (with anti-duplicate guard!).
        $missing = array_values(array_diff($settings->requiredFields(), array_keys(array_filter($collected))));
        $allProductsPool = $focusedProducts ?: $catalog;

        // If pending order details were modified by the customer while awaiting confirmation
        // (e.g. «تمام بس غير العنوان لأسيوط وخليهم قطعتين»), always refresh the draft & buttons.
        $pendingModified = false;
        if ($state->state === SellerBotConversation::STATE_AWAITING_CONFIRMATION
            && $state->activeOrder?->status === SellerBotOrder::STATUS_PENDING
            && empty($missing)
            && !empty($result['items'])
            && $mode !== 'negotiating'
            && !$this->isUnambiguousCancelText($body)) {
            $client = $this->stores->for($settings);
            $healedCheck = $this->healItems($result['items'], $allProductsPool, $client, $settings);
            $addrCheck = $this->normalizeAddressWithGovernorate((string) ($collected['address'] ?? ''));
            $sigCheck = $this->orderSignature($healedCheck, $collected, $addrCheck);
            $pendingModified = $sigCheck !== ($state->memory['pending_signature'] ?? null);
        }

        $effectiveReady = !empty($result['order_ready']) || $pendingModified;

        if ($effectiveReady && empty($missing) && !empty($result['items'])) {
            $this->handleOrderReadyTurn(
                $settings, $session, $conversation, $state, $collected, $result, $allProductsPool, $cleanReply, $body
            );
            return;
        }

        // Forced closing retry ONLY on clear purchase intent / confirmation without questions.
        if (empty($result['order_ready'])
            && empty($missing)
            && !empty($focusedProducts)
            && $mode !== 'existing_order_followup'
            && $mode !== 'negotiating'
            && ($this->customerConfirmed($body)
                || ($mode === 'ordering' && !empty($result['items']) && !str_contains($body, '؟') && !str_contains($body, '?')))) {
            try {
                $retry = $this->generate(
                    $settings,
                    $conversation,
                    $state,
                    $body,
                    $knowledge,
                    $focusedProducts,
                    $catalog,
                    $contextRows,
                    $olderAnchorsNote,
                    $recentStoreFollowup,
                    $quoteNote,
                    'العميل أكد الشراء صراحة في آخر رسالة. أرجع order_ready=true فوراً واملأ items من قائمة المتجر بـ product_id الحقيقي والكمية الصحيحة وtotal النهائي شامل الشحن ورسوم COD.'
                );
            } catch (\Throwable $e) {
                $retry = null;
            }
            if ($retry && !empty($retry['order_ready']) && !empty($retry['items'])) {
                $retryReply = $this->cleanReply((string) ($retry['reply'] ?? $cleanReply));
                $this->handleOrderReadyTurn(
                    $settings, $session, $conversation, $state, $collected, $retry, $allProductsPool, $retryReply, $body
                );
                return;
            }
        }

        if ($cleanReply !== '') {
            $this->sendText($settings, $session, $conversation, $cleanReply);
        }
    }

    /**
     * Decide whether to send/refresh confirmation buttons or answer a question
     * cleanly without duplicating identical pending order cards.
     */
    private function handleOrderReadyTurn(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        array $collected,
        array $result,
        array $productsPool,
        string $cleanReply,
        string $customerBody,
    ): void {
        if ($state->state === SellerBotConversation::STATE_AWAITING_CONFIRMATION && $state->activeOrder?->status === SellerBotOrder::STATUS_PENDING) {
            $client = $this->stores->for($settings);
            $healed = $this->healItems($result['items'] ?? [], $productsPool, $client, $settings);
            $addr = $this->normalizeAddressWithGovernorate((string) ($collected['address'] ?? ''));
            $sig = $this->orderSignature($healed, $collected, $addr);
            $oldSig = $state->memory['pending_signature'] ?? null;
            $wantsResend = (bool) preg_match('/(ابعت|ارسل|عيد|تاني).*(ملخص|زرار|أزرار|ازرار|تأكيد)/u', $customerBody);

            if ($oldSig !== null && $sig === $oldSig && !$wantsResend) {
                // Pending order is UNCHANGED — customer asked a question («بس هو كويس؟»).
                // Answer their question cleanly instead of spamming duplicate buttons!
                if ($cleanReply !== '') {
                    $this->sendText($settings, $session, $conversation, $cleanReply);
                }
                return;
            }

            // Order details CHANGED while pending (qty/address/item modified):
            // answer any question first or prepend it into the updated summary.
            $intro = ($cleanReply !== '' && (str_contains($customerBody, '؟') || str_contains($customerBody, '?')))
                ? $cleanReply
                : null;
            $this->askConfirmation($settings, $session, $conversation, $state, $collected, $result, $productsPool, $intro);
            return;
        }

        $this->askConfirmation($settings, $session, $conversation, $state, $collected, $result, $productsPool);
    }

    private function orderSignature(array $items, array $collected, ?string $normalizedAddress): string
    {
        $normItems = collect($items)->map(fn ($i) => [
            'id' => (string) ($i['product_id'] ?? ''),
            'name' => (string) ($i['name'] ?? ''),
            'qty' => (int) ($i['qty'] ?? 1),
        ])->values()->all();

        return md5(json_encode([
            'items' => $normItems,
            'name' => trim((string) ($collected['name'] ?? '')),
            'phone' => trim((string) ($collected['phone'] ?? '')),
            'address' => trim((string) ($normalizedAddress ?? '')),
            'notes' => trim((string) ($collected['notes'] ?? '')),
        ], JSON_UNESCAPED_UNICODE));
    }

    private function notifyHandoffNeeded(
        SellerBotSetting $settings,
        WhatsAppConversation $conversation,
        ?WhatsAppMessage $incoming,
        string $summary,
    ): void {
        $this->log($settings, $conversation, $incoming, 'handoff_needed', mb_substr($summary, 0, 300));

        // The reply just promised «خدمة العملاء هتكلمك» — queue the pause,
        // don't set it: applied by flushHandoffPause at the end of the turn
        // so THIS reply isn't suppressed by its own handoff. Not
        // owner-locked: customer resume-words still clear it afterwards.
        $this->pendingHandoffPause[$conversation->id] = now()->addMinutes((int) ($settings->human_pause_minutes ?? 15));

        $cacheKey = 'sbot_handoff_push_' . $conversation->id;
        if (!Cache::add($cacheKey, 1, now()->addMinutes(15))) {
            return;
        }
        try {
            ExpoPushService::notifyIncoming(
                $settings->user_id,
                '🔔 متابعة مطلوبة — البياع',
                ($conversation->contact_name ?: $conversation->contact_phone ?: 'عميل') . ': ' . mb_substr($summary, 0, 100),
                [
                    'conversation_id' => $conversation->id,
                    'conversation_title' => $conversation->contact_name ?: ($conversation->contact_phone ? '+' . $conversation->contact_phone : 'عميل'),
                    'chat_jid' => $conversation->contact_jid,
                    'session_id' => (string) ($conversation->session_id ?? ''),
                    'message_ts' => (string) (now()->getTimestamp() * 1000),
                    'avatar' => '/api/crm/avatar/' . $conversation->id,
                ]
            );
        } catch (\Throwable $e) {
            Log::debug('SellerBot handoff push failed: ' . $e->getMessage());
        }
    }

    /**
     * Apply the handoff pause queued during this turn — runs in a finally
     * from handleIncoming so it lands after every reply path. Never
     * shortens a longer pause parked by a human mid-turn.
     */
    private function flushHandoffPause(WhatsAppConversation $conversation): void
    {
        $until = $this->pendingHandoffPause[$conversation->id] ?? null;
        unset($this->pendingHandoffPause[$conversation->id]);
        if (!$until) {
            return;
        }
        $conversation->refresh();
        if (!$conversation->ai_disabled_until || $conversation->ai_disabled_until->lt($until)) {
            $conversation->update(['ai_disabled_until' => $until]);
        }
    }

    // ------------------------------------------------------------------
    // Phone, Confirmation & Reply Text Helpers
    // ------------------------------------------------------------------

    private function jidPhone(?string $jid): ?string
    {
        $jid = (string) $jid;
        if (!str_ends_with($jid, '@s.whatsapp.net')) {
            return null;
        }
        $digits = preg_replace('/\D+/', '', explode('@', $jid)[0]);
        return $digits !== '' ? $digits : null;
    }

    private function validPhone(string $phone): bool
    {
        $d = preg_replace('/\D+/', '', $phone) ?? '';
        if (str_starts_with($d, '0020')) {
            $d = '0' . substr($d, 4);
        } elseif (str_starts_with($d, '20')) {
            $d = '0' . substr($d, 2);
        }
        if (!preg_match('/^01[0125]\d{8}$/', $d)) {
            return false;
        }
        $tail = substr($d, 3);
        if (preg_match('/^(.)\1{7}$/', $tail)) {
            return false;
        }
        return !str_contains('0123456789098765432109876543210', $tail);
    }

    private function hasQuestionOrCaveat(string $body): bool
    {
        if (str_contains($body, '؟') || str_contains($body, '?')) {
            return true;
        }
        $t = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if (preg_match('/(?<![\p{L}])(بس|غير|بدل|تعديل|زود|قلل|خلي|بكام|كام|امتى|ازاي|ليه|لماذا|ينفع|ممكن|ولا|عنوان|رقم|كميه|كمية|قطعتين|علبتين)(?![\p{L}])/u', $t)) {
            return true;
        }
        return false;
    }

    private function customerConfirmed(string $body): bool
    {
        if ($this->hasQuestionOrCaveat($body)) {
            return false;
        }
        $norm = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if (preg_match('/(?<![\p{L}])(مش|موش|ما|لا|لأ|مؤجل|فكر)(?![\p{L}])/u', $norm)) {
            return false;
        }
        return (bool) preg_match(
            '/(تاكيد|تأكيد|اكد|أكدت|اتاكد|متاكد|موافق|اتفقنا|ماشي|ايوه|تمام|تم الطلب|يلا بينا|هاته|هاتها|عايزه|عايزها|عايز اطلب|عاوز اطلب|ابعته|ابعتها|ابعتلي|سجله|كمّل|كمل|خلاص)/u',
            $norm
        );
    }

    private function isUnambiguousConfirmText(string $body): bool
    {
        $b = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if ($b === '' || $this->hasQuestionOrCaveat($b)) {
            return false;
        }
        $negated = (bool) preg_match('/(مش|موش|ما|لا|لأ|محظور)[\s\p{L}]{0,25}(اوردر|طلب|اكد|تأكيد|تاكيد)/u', $b);
        if ($negated) {
            return false;
        }
        if ($this->isConfirmText($b)) {
            return true;
        }
        $words = preg_split('/\s+/u', $b, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        if (count($words) <= 6 && preg_match('/(تاكيد|تأكيد|اكد|أكدت|اتاكد|اكده|confirm|اوكي|موافق|اتفقنا|ماشي|ماشى|ايوه|ايوة|تمام|خلاص|كمل)/u', $b)) {
            return true;
        }
        return false;
    }

    private function isUnambiguousCancelText(string $body): bool
    {
        $b = str_replace(['أ', 'إ', 'آ'], 'ا', mb_strtolower(trim($body)));
        if ($b === '' || str_contains($b, '؟') || str_contains($b, '?')) {
            return false;
        }
        if ($this->isCancelText($b)) {
            return true;
        }
        $negated = (bool) preg_match('/(مش|موش|ما|لا|لأ)[\s\p{L}]{0,20}(الغاء|الغي|cancel)/u', $b);
        return !$negated && (bool) preg_match('/(?<![\p{L}])(الغاء|الغي|cancel|شيل الطلب|امسح الطلب)(?![\p{L}])/u', $b);
    }

    public static function stripAiTag(string $text): string
    {
        // Remove one or more leading AI badge headers so context & replies never double-tag.
        return ltrim((string) preg_replace('/^(?:\s*\*(?:مساعد\s+سوقلايف\s+)?AI\*\s*✦\s*)+/u', '', $text));
    }

    private function cleanReply(string $text): string
    {
        $text = self::stripAiTag($text);
        $text = str_replace(['**', '__', '`', '###', '##'], '', $text);
        $text = preg_replace('/^[ \t]*-\s+/mu', '• ', (string) $text);
        $text = preg_replace('/[^\S\n]+/u', ' ', (string) $text);
        $text = preg_replace('/\n{3,}/', "\n\n", (string) $text);
        return trim((string) $text);
    }

    // ------------------------------------------------------------------
    // Buttons / confirm / cancel / negotiate
    // ------------------------------------------------------------------

    private function handleButtonTap(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        WhatsAppMessage $incoming,
        string $buttonId,
    ): void {
        if (preg_match('/^sbot_pick_(\d+)$/', $buttonId, $pm)) {
            $product = SellerBotProduct::where('seller_bot_setting_id', $settings->id)
                ->where('product_id', (string) $pm[1])
                ->first();
            if (!$product) {
                $this->sendText($settings, $session, $conversation, 'المنتج ده مش متاح حالياً يا فندم — تحب أرشحلك بديل؟');
                return;
            }
            $this->log($settings, $conversation, $incoming, 'upsell_pick', "العميل اختار «{$product->name}» من التوصيات");
            $this->runSellerTurn(
                $settings,
                $session,
                $conversation,
                $state,
                'العميل ضغط على «' . $product->name . '» من رسالة التوصيات.',
                $incoming,
                'العميل مهتم بالمنتج ده — اعرضه باختصار (مميزاته وسعره وعرضه لو فيه) واسأله لو حابب يضيفه كطلب جديد. بياناته محفوظة في collected فمتسألهاش تاني.',
                (string) $product->product_id
            );
            return;
        }

        if (!preg_match('/^sbot_(confirm|cancel)_(\d+)$/', $buttonId, $m)) {
            $this->runSellerTurn($settings, $session, $conversation, $state, (string) ($button['text'] ?? $buttonId), $incoming);
            return;
        }

        [, $action, $orderId] = $m;
        $order = SellerBotOrder::where('id', (int) $orderId)
            ->where('session_id', $session->id)
            ->first();

        if (!$order) {
            $this->sendText($settings, $session, $conversation, 'معلش، مش قادر ألاقي الطلب ده — ممكن تقولي تاني محتاج إيه؟');
            return;
        }

        if ($action === 'confirm') {
            if ($order->status === SellerBotOrder::STATUS_PENDING) {
                $this->log($settings, $conversation, $incoming, 'order_confirmed', "طلب #{$order->id} اتأكد بزرار واتساب");
                $this->confirmOrder($settings, $session, $conversation, $state, $order);
            } else {
                $this->sendText($settings, $session, $conversation, 'طلبك متأكد بالفعل يا فندم 🌹 أي حاجة تانية تحب تسأل عليها؟');
            }
            return;
        }

        if ($order->status === SellerBotOrder::STATUS_PENDING) {
            $this->log($settings, $conversation, $incoming, 'order_cancel_tap', "طلب #{$order->id} — العميل ضغط إلغاء، بدء التفاوض");
            $this->startNegotiation($settings, $session, $conversation, $state, $order, $incoming);
        } else {
            $this->sendText($settings, $session, $conversation, 'طلبك اتأكد ودخل التنفيذ بالفعل — لو محتاج تعديل ابعتلي التفاصيل وهظبطهالك.');
        }
    }

    // ------------------------------------------------------------------
    // Item Healing, Governorate Normalization & Pricing
    // ------------------------------------------------------------------

    private function healItems(array $items, array $products, ?SellerStoreClient $client = null, ?SellerBotSetting $settings = null): array
    {
        $catalog = $products;
        if ($settings) {
            $dbRows = SellerBotProduct::where('seller_bot_setting_id', $settings->id)->get()->map->toCatalogArray()->all();
            foreach ($dbRows as $dr) {
                $did = (string) ($dr['id'] ?? '');
                if ($did !== '' && !collect($catalog)->contains(fn ($p) => (string) ($p['id'] ?? '') === $did)) {
                    $catalog[] = $dr;
                }
            }
        }
        $byId = collect($catalog)->keyBy(fn ($p) => (string) ($p['id'] ?? ''));

        foreach ($items as &$it) {
            $rawAiName = (string) ($it['name'] ?? '');
            $id = (string) ($it['product_id'] ?? '');
            $match = $id !== '' ? $byId->get($id) : null;

            if (!$match) {
                $match = $this->matchProductByName($it, $catalog);
            }

            if (!$match && $client) {
                $candidates = $client->searchProducts($rawAiName, 4);
                if (!$candidates) {
                    foreach ($this->keywords($rawAiName) as $kw) {
                        foreach ($client->searchProducts($kw, 4) as $p) {
                            $k = $p['id'] ?? $p['name'];
                            if (!collect($candidates)->contains(fn ($x) => ($x['id'] ?? $x['name']) === $k)) {
                                $candidates[] = $p;
                            }
                        }
                    }
                }
                $match = $this->matchProductByName($it, $candidates);
            }

            // Only extract bundle count from the AI's raw wording when that
            // count is NOT already part of the official catalog title (e.g.
            // «عرض 4 علب كنوكي» → qty=4, NEVER «بوكس فوط 20 قطعه» → qty=20!).
            $officialName = (string) ($match['name'] ?? '');
            if (preg_match('/(\d+)\s*(علب|علبة|قطع|قطعة|حبة|كيس|زوج|سط)/u', $rawAiName, $qm)
                && ($officialName === '' || !str_contains(SellerBotProduct::normalizeName($officialName), SellerBotProduct::normalizeName($qm[0])))
                && (int) $qm[1] > (int) ($it['qty'] ?? 1)) {
                $it['qty'] = (int) $qm[1];
            }

            if ($match) {
                $it['product_id'] = $match['id'] ?? $it['product_id'];
                if ($officialName !== '') {
                    $it['name'] = $officialName;
                }
                if (($match['price'] ?? null) !== null && $match['price'] !== '') {
                    $it['price'] = (float) $match['price'];
                }
            } else {
                $it['product_id'] = null;
            }
        }

        return $items;
    }

    private function matchProductByName(array $item, array $products): ?array
    {
        $tokens = array_values(array_filter(array_map(
            fn ($t) => $this->stemToken($t),
            preg_split('/[^\p{L}\p{N}]+/u', SellerBotProduct::normalizeName((string) ($item['name'] ?? ''))) ?: []
        ), fn ($t) => mb_strlen($t) >= 3));
        if (!$tokens || !$products) {
            return null;
        }

        $best = null;
        $bestScore = 0;
        foreach ($products as $p) {
            $pn = SellerBotProduct::normalizeName((string) ($p['name'] ?? ''));
            $score = 0;
            foreach ($tokens as $t) {
                if (str_contains($pn, $t)) {
                    $score++;
                }
            }
            if ($score > $bestScore) {
                $bestScore = $score;
                $best = $p;
            }
        }

        $required = min(2, max(1, count($tokens)));
        return $best && $bestScore >= $required ? $best : null;
    }

    /**
     * Canonical governorate → [fee, aliases...] (cities, districts, Arabic spellings).
     */
    private const GOVERNORATES = [
        'القاهرة' => ['fee' => 39, 'terms' => ['القاهرة', 'قاهرة', 'مدينه نصر', 'مدينة نصر', 'مصر الجديدة', 'مصر الجديده', 'المعادي', 'المعادى', 'حلوان', 'التجمع', 'القاهرة الجديدة', 'الرحاب', 'مدينتي', 'مدينتى', 'شبرا', 'حدائق القبة', 'حدائق القبه', 'عين شمس', 'الزمالك', 'المقطم', 'العباسية', 'المرج', 'المطرية', 'وسط البلد', 'العتبة', 'الزيتون', 'دار السلام', 'البساتين', 'الشروق', 'بدر', 'العبور']],
        'الجيزة' => ['fee' => 39, 'terms' => ['الجيزة', 'جيزة', 'الهرم', 'فيصل', 'الدقي', 'الدقى', 'المهندسين', '6 اكتوبر', '٦ اكتوبر', 'اكتوبر', 'الشيخ زايد', 'زايد', 'العجوزة', 'امبابة', 'إمبابة', 'الوراق', 'بولاق الدكرور', 'العمرانية', 'حدائق الاهرام', 'البدرشين', 'الحوامدية', 'كرداسة', 'الصف', 'أطفيح', 'اطفيح']],
        'الإسكندرية' => ['fee' => 39, 'terms' => ['الإسكندرية', 'اسكندرية', 'سيدي بشر', 'سيدى بشر', 'سموحة', 'العجمي', 'العجمى', 'المنتزه', 'ميامي', 'ميامى', 'محرم بك', 'سان ستيفانو', 'جليم', 'ستانلي', 'الابراهيمية', 'سيدي جابر', 'رشدي', 'العصافرة', 'المندرة', 'برج العرب', 'العامرية', 'ابو قير', 'لوران', 'كامب شيزار']],
        'القليوبية' => ['fee' => 39, 'terms' => ['القليوبية', 'قليوبية', 'بنها', 'شبرا الخيمة', 'شبرا الخيمه', 'قليوب', 'الخانكة', 'طوخ', 'كفر شكر', 'القناطر']],
        'الشرقية' => ['fee' => 39, 'terms' => ['الشرقية', 'شرقية', 'الزقازيق', 'العاشر من رمضان', 'العاشر', 'بلبيس', 'منيا القمح', 'فاقوس', 'ابو حماد', 'ههيا', 'الحسينية']],
        'الدقهلية' => ['fee' => 39, 'terms' => ['الدقهلية', 'دقهلية', 'المنصورة', 'طلخا', 'ميت غمر', 'السنبلاوين', 'بلقاس', 'دكرنس', 'شربين', 'المنزلة']],
        'الغربية' => ['fee' => 39, 'terms' => ['الغربية', 'غربية', 'طنطا', 'المحلة', 'المحلة الكبرى', 'كفر الزيات', 'زفتى', 'زفتي', 'السنطة', 'بسيون', 'قطور', 'سمنود']],
        'المنوفية' => ['fee' => 39, 'terms' => ['المنوفية', 'منوفية', 'شبين الكوم', 'السادات', 'مدينة السادات', 'منوف', 'اشمون', 'الباجور', 'قويسنا', 'تلا']],
        'البحيرة' => ['fee' => 39, 'terms' => ['البحيرة', 'بحيرة', 'دمنهور', 'كفر الدوار', 'ايتاي البارود', 'كوم حمادة', 'رشيد', 'ادكو', 'ابو حمص', 'وادي النطرون']],
        'كفر الشيخ' => ['fee' => 39, 'terms' => ['كفر الشيخ', 'كفر شيخ', 'دسوق', 'فوه', 'بيلا', 'الحامول', 'بلطيم']],
        'دمياط' => ['fee' => 39, 'terms' => ['دمياط', 'دمياط الجديدة', 'رأس البر', 'فارسكور', 'الزرقا']],
        'بورسعيد' => ['fee' => 39, 'terms' => ['بورسعيد', 'بور سعيد', 'بورفؤاد']],
        'الإسماعيلية' => ['fee' => 39, 'terms' => ['الإسماعيلية', 'اسماعيلية', 'القنطرة', 'فايد', 'التل الكبير', 'الابطال', 'الأبطال']],
        'السويس' => ['fee' => 39, 'terms' => ['السويس', 'سويس', 'العين السخنة']],
        'الفيوم' => ['fee' => 39, 'terms' => ['الفيوم', 'فيوم', 'فايوم', 'ابشواي', 'سنورس', 'اطسا']],
        'بني سويف' => ['fee' => 39, 'terms' => ['بني سويف', 'بنى سويف', 'الواسطي', 'ببا', 'ناصر', 'اهناسيا']],
        'المنيا' => ['fee' => 39, 'terms' => ['المنيا', 'منيا', 'ملوي', 'سمالوط', 'بني مزار', 'مغاغة', 'ابو قرقاص']],
        'أسيوط' => ['fee' => 47, 'terms' => ['أسيوط', 'اسيوط', 'أسيوط الجديدة', 'ديروط', 'منفلوط', 'القوصية', 'ابو تيج', 'أبنوب', 'ابنوب']],
        'سوهاج' => ['fee' => 47, 'terms' => ['سوهاج', 'جرجا', 'اخميم', 'طهطا', 'طما', 'المراغة', 'البلينا']],
        'قنا' => ['fee' => 47, 'terms' => ['قنا', 'نجع حمادي', 'قوص', 'دشنا', 'فرشوط', 'ابو تشت', 'المراشدة']],
        'الأقصر' => ['fee' => 47, 'terms' => ['الأقصر', 'اقصر', 'اسنا', 'أرمنت', 'ارمنت']],
        'أسوان' => ['fee' => 47, 'terms' => ['أسوان', 'اسوان', 'ادفو', 'كوم امبو', 'نصر النوبة']],
        'مطروح' => ['fee' => 70, 'terms' => ['مطروح', 'مرسى مطروح', 'العلمين', 'الساحل الشمالي', 'الحمام', 'الضبعة', 'سيوة']],
        'البحر الأحمر' => ['fee' => 70, 'terms' => ['البحر الأحمر', 'بحر احمر', 'الغردقة', 'سفاجا', 'القصير', 'مرسى علم', 'رأس غارب']],
        'جنوب سيناء' => ['fee' => 70, 'terms' => ['جنوب سيناء', 'شرم الشيخ', 'دهب', 'نويبع', 'طور سيناء', 'الطور', 'طابا']],
        'شمال سيناء' => ['fee' => 70, 'terms' => ['شمال سيناء', 'العريش', 'الشيخ زويد', 'بئر العبد']],
        'الوادي الجديد' => ['fee' => 70, 'terms' => ['الوادي الجديد', 'وادى جديد', 'وادي جديد', 'الخارجة', 'الداخلة', 'الفرافرة']],
    ];

    /**
     * Returns ['name' => canonicalGovernorate, 'fee' => int] or null.
     */
    private function detectGovernorate(?string $text): ?array
    {
        if (!$text || trim($text) === '') {
            return null;
        }
        $norm = SellerBotProduct::normalizeName($text);
        // Check longest/most specific phrases first so «جنوب سيناء» beats «سيناء» and «شبرا الخيمة» beats «شبرا».
        $candidates = [];
        foreach (self::GOVERNORATES as $gov => $info) {
            foreach ($info['terms'] as $term) {
                $tn = SellerBotProduct::normalizeName($term);
                $candidates[] = ['gov' => $gov, 'fee' => $info['fee'], 'term' => $tn, 'len' => mb_strlen($tn)];
            }
        }
        usort($candidates, fn ($a, $b) => $b['len'] <=> $a['len']);

        foreach ($candidates as $c) {
            if (preg_match('/(?<![\p{L}\p{N}])(?:و|ف|ب|ك|ل|لل|بال|وال|فال|كال)?' . preg_quote($c['term'], '/') . '(?![\p{L}\p{N}])/u', $norm)) {
                return ['name' => $c['gov'], 'fee' => (int) $c['fee']];
            }
        }
        return null;
    }

    private function governorateFee(?string $address): ?int
    {
        return $this->detectGovernorate($address)['fee'] ?? null;
    }

    /**
     * Appends canonical governorate name when customer wrote only a city/district
     * (e.g. «طنطا شارع البحر» → «طنطا شارع البحر، الغربية») so SuqLive's
     * /api/bot/quote recognizes the governorate cleanly.
     */
    private function normalizeAddressWithGovernorate(?string $address): string
    {
        $address = trim((string) $address);
        if ($address === '') {
            return '';
        }
        $gov = $this->detectGovernorate($address);
        if (!$gov) {
            return $address;
        }
        $normAddr = SellerBotProduct::normalizeName($address);
        $normGov = SellerBotProduct::normalizeName($gov['name']);
        if (str_contains($normAddr, $normGov)) {
            return $address;
        }
        return $address . '، ' . $gov['name'];
    }

    private function detectAddressForQuote(?string $collectedAddress, string $body, array $contextRows): ?string
    {
        if ($collectedAddress && $this->detectGovernorate($collectedAddress)) {
            return $this->normalizeAddressWithGovernorate($collectedAddress);
        }
        if ($this->detectGovernorate($body)) {
            return $this->normalizeAddressWithGovernorate($body);
        }
        foreach (array_reverse($contextRows) as $row) {
            if (($row['direction'] ?? '') === 'incoming' && $this->detectGovernorate((string) ($row['raw_text'] ?? ''))) {
                return $this->normalizeAddressWithGovernorate((string) $row['raw_text']);
            }
        }
        return $collectedAddress ?: null;
    }

    /**
     * Compute effective subtotal for an item using its bundle offers when qty matches.
     */
    private function itemLineSubtotal(array $item, array $products): ?float
    {
        $qty = max(1, (int) ($item['qty'] ?? 1));
        $pid = (string) ($item['product_id'] ?? '');
        $product = collect($products)->first(fn ($x) => (string) ($x['id'] ?? '') === $pid);

        if ($product && !empty($product['offers']) && is_array($product['offers'])) {
            foreach ($product['offers'] as $o) {
                if (is_array($o) && (int) ($o['qty'] ?? $o['quantity'] ?? 0) === $qty && is_numeric($o['price'] ?? $o['total'] ?? null)) {
                    return (float) ($o['price'] ?? $o['total']);
                }
            }
        }

        $unit = $item['price'] ?? ($product['price'] ?? null);
        return is_numeric($unit) ? ((float) $unit * $qty) : null;
    }

    private function computeOrderTotal(array $items, ?string $address, array $products): ?float
    {
        $subtotal = 0.0;
        $productFees = 0.0;
        foreach ($items as $it) {
            $sub = $this->itemLineSubtotal($it, $products);
            if ($sub === null) {
                return null;
            }
            $subtotal += $sub;
            $p = collect($products)->first(fn ($x) => (string) ($x['id'] ?? '') === (string) ($it['product_id'] ?? ''));
            $fee = $p['shipping_fee'] ?? null;
            if (is_numeric($fee)) {
                $productFees += (float) $fee;
            }
        }
        $gov = $this->governorateFee($address);
        return $subtotal + ($gov ?? 0) + $productFees + 9;
    }

    private function buildQuoteContext(
        SellerBotSetting $settings,
        array $focusedProducts,
        array $activeItems,
        ?string $address,
    ): string {
        $gov = $this->detectGovernorate($address);
        if (!$focusedProducts || !$gov) {
            return '';
        }

        $lines = ["حسبة الشحن والتوصيل الرسمية لمحافظة «{$gov['name']}» (شحن المحافظة {$gov['fee']} ج + تحصيل COD 9 ج + رسوم المنتج الإضافية إن وجدت):"];

        // If we have active_items from memory, run live /api/bot/quote on them first.
        $quotedActiveIds = [];
        if ($activeItems && count($activeItems) > 0) {
            $client = $this->stores->for($settings);
            $healedActive = $this->healItems($activeItems, $focusedProducts, $client, $settings);
            $live = $this->quoteOrder($settings, $client, $healedActive, $address);
            if ($live && !empty($live['success']) && is_numeric($live['total'] ?? null)) {
                $desc = collect($live['items'] ?? $healedActive)->map(fn ($i) => ($i['name'] ?? '') . ' ×' . ($i['qty'] ?? 1))->implode(' + ');
                $lines[] = "• الطلب النشط ({$desc}): سعر المنتجات {$live['subtotal']} + شحن {$live['shipping_cost']} + تحصيل {$live['cod_fee']} = الإجمالي النهائي {$live['total']} جنيه.";
                foreach ($healedActive as $ha) {
                    $quotedActiveIds[] = (string) ($ha['product_id'] ?? '');
                }
            }
        }

        foreach (array_slice($focusedProducts, 0, 3) as $p) {
            $pid = (string) ($p['id'] ?? '');
            $pFee = is_numeric($p['shipping_fee'] ?? null) ? (float) $p['shipping_fee'] : 0;
            $price = is_numeric($p['price'] ?? null) ? (float) $p['price'] : null;
            if ($price !== null) {
                $total1 = $price + $pFee + $gov['fee'] + 9;
                $shipSum = $pFee + $gov['fee'];
                $lines[] = "• {$p['name']} (قطعة واحدة): سعر {$price} + شحن إجمالي {$shipSum} (محافظة {$gov['fee']} + منتج {$pFee}) + 9 تحصيل = الإجمالي النهائي {$total1} جنيه.";
            }
            if (!empty($p['offers']) && is_array($p['offers'])) {
                foreach ($p['offers'] as $o) {
                    if (!is_array($o)) {
                        continue;
                    }
                    $oq = (int) ($o['qty'] ?? $o['quantity'] ?? 0);
                    $op = $o['price'] ?? $o['total'] ?? null;
                    if ($oq >= 2 && is_numeric($op)) {
                        $free = !empty($o['free_shipping']);
                        $shipTotal = $free ? 0 : ($pFee + $gov['fee']);
                        $totalOffer = (float) $op + $shipTotal + 9;
                        $lbl = $o['label'] ?? "{$oq} قطع";
                        $lines[] = "  - عرض {$lbl} (×{$oq}): سعر العرض {$op} + شحن {$shipTotal} + 9 تحصيل = الإجمالي النهائي {$totalOffer} جنيه.";
                    }
                }
            }
        }

        return implode("\n", $lines);
    }

    private function quoteOrder(
        SellerBotSetting $settings,
        SellerStoreClient $client,
        array $items,
        ?string $address,
    ): ?array {
        if (trim((string) ($settings->store_quote_path ?? '')) === '' || !$client->isConfigured()) {
            return null;
        }
        $normAddress = $this->normalizeAddressWithGovernorate($address);
        try {
            $resp = $client->getQuote(
                $settings->store_slug ?: 'trendat',
                array_values(array_map(fn ($it) => [
                    'product_id' => $it['product_id'] ?? null,
                    'qty' => max(1, (int) ($it['qty'] ?? 1)),
                ], $items)),
                $normAddress !== '' ? $normAddress : $address
            );
            return is_array($resp) ? $resp : null;
        } catch (\Throwable $e) {
            return ['success' => false, 'error' => $e->getMessage()];
        }
    }

    private function askConfirmation(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        array $collected,
        array $result,
        array $products = [],
        ?string $introText = null,
    ): void {
        if (!empty($collected['phone']) && !$this->validPhone((string) $collected['phone'])) {
            unset($collected['phone']);
            $state->update(['collected' => $collected]);
            $this->log($settings, $conversation, null, 'phone_invalid', 'رقم غير صالح في collected — اتشال');
            if (in_array('phone', $settings->requiredFields(), true)) {
                $this->sendText($settings, $session, $conversation, 'يا فندم الرقم اللي وصلني مش مظبوط — ممكن تبعتلي رقم موبايلك الصح 11 رقم يبدأ بـ 010/011/012/015 عشان المندوب يقدر يوصلك؟');
                return;
            }
        }

        $orderPhone = $collected['phone'] ?? null;
        if (!$this->validPhone((string) $orderPhone)) {
            $orderPhone = $this->jidPhone($conversation->contact_jid);
        }
        if (!$this->validPhone((string) $orderPhone)) {
            $orderPhone = $conversation->contact_phone;
        }
        if (!$this->validPhone((string) $orderPhone)) {
            $this->log($settings, $conversation, null, 'phone_missing', 'مفيش رقم صالح للأوردر — طلب من العميل');
            $this->sendText($settings, $session, $conversation, 'يا فندم خطوة أخيرة — ممكن تبعتلي رقم موبايلك الصح 11 رقم يبدأ بـ 010/011/012/015 عشان نقدر نأكد الأوردر؟');
            return;
        }
        if (($collected['phone'] ?? null) !== $orderPhone) {
            $collected['phone'] = $orderPhone;
            $state->update(['collected' => $collected]);
        }

        $order = $state->activeOrder;
        if (!$order || $order->status !== SellerBotOrder::STATUS_PENDING) {
            $order = new SellerBotOrder();
            $order->user_id = $settings->user_id;
            $order->session_id = $session->id;
            $order->conversation_id = $conversation->id;
            $order->customer_jid = $conversation->contact_jid;
        }

        $client = $this->stores->for($settings);
        $items = $this->healItems($result['items'] ?? [], $products, $client, $settings);
        $normalizedAddress = $this->normalizeAddressWithGovernorate($collected['address'] ?? '');

        $quote = $this->quoteOrder($settings, $client, $items, $normalizedAddress);
        if ($quote && !empty($quote['success']) && is_numeric($quote['total'] ?? null)) {
            if (($quote['governorate_detected'] ?? true) === false && !$this->detectGovernorate($normalizedAddress)) {
                $this->log($settings, $conversation, null, 'quote_gov_ask', 'المحافظة مش متعرفة — سؤال العميل قبل التأكيد');
                $this->sendText($settings, $session, $conversation, 'تمام يا فندم، عشان نأكد سعر الشحن النهائي — حضرتك في أنهي محافظة بالظبط؟');
                return;
            }
            $total = (float) $quote['total'];
            $this->log($settings, $conversation, null, 'quote', "تسعير المتجر: {$total} (شحن {$quote['shipping_cost']} + COD {$quote['cod_fee']})");
        } else {
            if ($quote && empty($quote['success'])) {
                $this->log($settings, $conversation, null, 'quote_failed', 'فشل تسعير المتجر: ' . mb_substr(json_encode($quote, JSON_UNESCAPED_UNICODE), 0, 300));
            }
            $total = $this->computeOrderTotal($items, $normalizedAddress, $products)
                ?? $result['total']
                ?? $this->sumItems($items);
        }

        $order->fill([
            'customer_phone' => $orderPhone,
            'customer_name' => $collected['name'] ?? null,
            'address' => $normalizedAddress !== '' ? $normalizedAddress : ($collected['address'] ?? null),
            'notes' => $collected['notes'] ?? null,
            'items' => $items,
            'total' => $total,
            'currency' => $settings->currency ?: 'جنيه',
            'status' => SellerBotOrder::STATUS_PENDING,
            'cancel_reason' => null,
        ])->save();

        $mem = is_array($state->memory) ? $state->memory : [];
        $mem['mode'] = 'awaiting_confirmation';
        $mem['active_items'] = $items;
        $mem['pending_signature'] = $this->orderSignature($items, $collected, $normalizedAddress);

        $state->update([
            'state' => SellerBotConversation::STATE_AWAITING_CONFIRMATION,
            'active_order_id' => $order->id,
            'memory' => $mem,
        ]);

        $summary = $this->orderSummaryText($order, $settings, $products, $quote);
        if ($introText) {
            $summary = trim($introText) . "\n\n" . $summary;
        }

        $sent = $this->sendInteractive($session, $conversation, [
            'title' => 'تأكيد الطلب 🧾',
            'body' => $summary,
            'footer' => 'متجر تريندات — تأكيد الطلب',
            'buttons' => [
                ['id' => "sbot_confirm_{$order->id}", 'text' => 'تأكيد الطلب ✅'],
                ['id' => "sbot_cancel_{$order->id}", 'text' => 'إلغاء الطلب ❌'],
            ],
        ], $settings->user_id);

        if ($sent) {
            $order->update(['confirm_message_id' => $sent->id]);
            $state->update(['text_fallback' => false]);
            $this->log($settings, $conversation, null, 'buttons_sent', "أزرار تأكيد طلب #{$order->id}");
        } else {
            $state->update(['text_fallback' => true]);
            $this->sendText($settings, $session, $conversation, $summary . "\n\nللتأكيد اكتب: 1\nللإلغاء اكتب: 2");
            $this->log($settings, $conversation, null, 'buttons_fallback', "فشل إرسال الأزرار — تم التحويل لتأكيد نصي لطلب #{$order->id}");
        }
    }

    private function confirmOrder(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        SellerBotOrder $order,
    ): void {
        $order->update([
            'status' => SellerBotOrder::STATUS_CONFIRMED,
            'confirmed_at' => now(),
        ]);

        $client = $this->stores->for($settings);
        if (trim((string) $settings->store_order_path) !== '' && $client->isConfigured()) {
            $itemNames = collect($order->items ?? [])->pluck('name')->filter()->implode(' ');
            $items = $this->healItems(
                $order->items ?? [],
                $itemNames !== '' ? $client->searchProducts($itemNames) : [],
                $client,
                $settings
            );
            if ($items !== ($order->items ?? [])) {
                $order->update(['items' => $items]);
            }
            $pushAddress = $this->normalizeAddressWithGovernorate($order->address);
            try {
                $resp = $client->submitOrder(new SellerBotOrderPayload(
                    store: $settings->store_slug ?: 'trendat',
                    customer: [
                        'name' => $order->customer_name,
                        'phone' => $order->customer_phone,
                        'address' => $pushAddress !== '' ? $pushAddress : $order->address,
                        'notes' => $order->notes,
                    ],
                    items: $items,
                    total: $order->total !== null ? (float) $order->total : null,
                    currency: $order->currency,
                    notes: $order->notes,
                ));
                $order->update([
                    'status' => SellerBotOrder::STATUS_SUBMITTED,
                    'store_response' => $resp,
                    'store_order_id' => $resp['order_id'] ?? $resp['id'] ?? $resp['data']['id'] ?? null,
                ]);
            } catch (\Throwable $e) {
                $order->update([
                    'status' => SellerBotOrder::STATUS_SUBMIT_FAILED,
                    'store_response' => ['error' => mb_substr($e->getMessage(), 0, 500)],
                ]);
                $this->log($settings, $conversation, null, 'store_submit_failed', "طلب #{$order->id}: " . $e->getMessage());
            }
        }

        // Clear order-specific transient notes & active draft while keeping
        // durable customer contact profile (name/phone/address) for future orders.
        $collected = is_array($state->collected) ? $state->collected : [];
        unset($collected['notes']);
        $mem = is_array($state->memory) ? $state->memory : [];
        $mem['mode'] = 'idle';
        $mem['active_items'] = [];
        $mem['pending_signature'] = null;
        $mem['topic_summary'] = null;

        $state->update([
            'state' => SellerBotConversation::STATE_IDLE,
            'active_order_id' => null,
            'text_fallback' => false,
            'collected' => $collected,
            'memory' => $mem,
        ]);

        $name = $order->customer_name ?: 'فندم';
        $fresh = $order->fresh();
        $storeNo = $fresh?->store_response['order_number']
            ?? $fresh?->store_response['data']['order_number']
            ?? $fresh?->store_order_id
            ?? null;
        $tracking = $fresh?->store_response['tracking_url']
            ?? $fresh?->store_response['data']['tracking_url']
            ?? null;
        $orderLine = $storeNo ? "رقم طلبك في المتجر: {$storeNo}" : "رقم الطلب: #{$order->id}";
        $trackLine = $tracking ? "\nتتبع شحنتك من هنا: {$tracking}" : '';
        $storeTotal = $fresh?->store_response['total'] ?? $fresh?->store_response['data']['total'] ?? null;
        $totalLine = $storeTotal !== null && is_numeric($storeTotal)
            ? 'الإجمالي شامل الشحن والتحصيل: ' . $this->money($storeTotal, $order->currency)
            : 'الإجمالي: ' . $this->money($order->total, $order->currency);

        $this->sendText(
            $settings,
            $session,
            $conversation,
            "تم تأكيد طلبك يا {$name} ✅\n{$orderLine}\n{$totalLine}\nهنوصلك على: {$order->address}{$trackLine}\n\nشكراً لثقتك في تريندات 🌹"
        );

        try {
            ExpoPushService::notifyIncoming(
                $settings->user_id,
                '🛒 طلب جديد مؤكد — البياع',
                ($order->customer_name ?: $order->customer_phone ?: 'عميل') . ' — ' . $this->money($order->total, $order->currency),
                [
                    'conversation_id' => $conversation->id,
                    'conversation_title' => $conversation->contact_name ?: ($conversation->contact_phone ? '+' . $conversation->contact_phone : 'عميل'),
                    'chat_jid' => $conversation->contact_jid,
                    'session_id' => (string) ($conversation->session_id ?? ''),
                    'message_ts' => (string) (now()->getTimestamp() * 1000),
                    'avatar' => '/api/crm/avatar/' . $conversation->id,
                ]
            );
        } catch (\Throwable $e) {
            Log::debug('SellerBot owner push failed: ' . $e->getMessage());
        }

        // Unsolicited post-confirm upsell is disabled by default so the bot
        // never pitches products the customer didn't ask for or inflates ban footprint.
        if (!empty($settings->upsell_enabled)) {
            \App\Jobs\ProcessSellerBotUpsellJob::dispatch($order->id)->delay(now()->addSeconds(6));
        }
    }

    public function sendUpsell(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        ?SellerBotConversation $state,
        SellerBotOrder $order,
    ): void {
        if ($order->upsell_sent_at) {
            return;
        }

        $recs = $this->pickUpsellProducts($settings, $order, 3);
        $order->update(['upsell_sent_at' => now()]);
        if (empty($recs)) {
            return;
        }

        $name = $order->customer_name ?: 'فندم';
        $currency = $order->currency ?: ($settings->currency ?: 'جنيه');
        $lines = [];
        foreach ($recs as $i => $p) {
            $price = is_numeric($p['price'] ?? null) ? ' — ' . $this->money($p['price'], $currency) : '';
            $offer = '';
            $firstOffer = is_array($p['offers'] ?? null) ? ($p['offers'][0] ?? null) : null;
            if (is_array($firstOffer)) {
                $offer = ' (عرض: ' . ($firstOffer['label'] ?? ($firstOffer['qty'] ?? '?') . ' قطع')
                    . ' بـ' . ($firstOffer['price'] ?? '?')
                    . (!empty($firstOffer['save_text']) ? ' — ' . $firstOffer['save_text'] : '') . ')';
            } elseif (is_string($firstOffer) && $firstOffer !== '') {
                $offer = ' (' . $firstOffer . ')';
            }
            $lines[] = ($i + 1) . ') ' . ($p['name'] ?? '') . $price . $offer;
        }
        $body = "ومبروك الطلب يا {$name} 🎉\n"
            . "قبل ما الشحنة تتجهز — دول أكتر حاجات الناس بتزودها مع الطلب:\n"
            . implode("\n", $lines)
            . "\n\nدوس على اللي يعجبك وأنا أضيفهولك على طول 👇";

        $buttons = collect($recs)->map(fn ($p) => [
            'id' => 'sbot_pick_' . ($p['id'] ?? ''),
            'text' => mb_substr((string) ($p['name'] ?? ''), 0, 20),
        ])->all();

        $sent = $this->sendInteractive($session, $conversation, [
            'title' => 'توصية ليك 🎁',
            'body' => $body,
            'footer' => 'متجر تريندات',
            'buttons' => $buttons,
        ], $settings->user_id);

        if (!$sent) {
            $this->sendText(
                $settings,
                $session,
                $conversation,
                $body . "\n\nاكتب اسم المنتج لو حابب تضيفه 🌹"
            );
        }

        if ($state) {
            $existing = collect($state->last_products ?: []);
            $merged = collect($recs)
                ->merge($existing)
                ->unique(fn ($p) => (string) ($p['id'] ?? ''))
                ->take(10)
                ->values()
                ->all();
            $state->update(['last_products' => $merged]);
        }

        $this->log(
            $settings,
            $conversation,
            null,
            'upsell_sent',
            "توصيات بعد طلب #{$order->id}: " . collect($recs)->pluck('name')->implode('، ')
        );
    }

    private function pickUpsellProducts(SellerBotSetting $settings, SellerBotOrder $order, int $limit = 3): array
    {
        $bought = collect($order->items ?? [])
            ->pluck('product_id')->map(fn ($v) => (string) $v)->filter()->all();

        $rows = SellerBotProduct::where('seller_bot_setting_id', $settings->id)
            ->where(fn ($q) => $q->whereNull('stock')->orWhere('stock', '>', 0))
            ->get();
        if ($bought) {
            $rows = $rows->reject(fn ($r) => in_array((string) $r->product_id, $bought, true))->values();
        }
        if ($rows->isEmpty()) {
            return [];
        }

        $cats = SellerBotProduct::where('seller_bot_setting_id', $settings->id)
            ->whereIn('product_id', $bought)
            ->pluck('category')->filter()->unique()->all();

        return $rows
            ->sortByDesc(fn ($r) =>
                (in_array($r->category, $cats, true) ? 2 : 0)
                + (!empty($r->offers) ? 1 : 0))
            ->take($limit)
            ->map->toCatalogArray()
            ->values()
            ->all();
    }

    private function startNegotiation(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        SellerBotOrder $order,
        ?WhatsAppMessage $incoming,
    ): void {
        $order->update(['status' => SellerBotOrder::STATUS_PENDING]);
        $mem = is_array($state->memory) ? $state->memory : [];
        $mem['mode'] = 'negotiating';
        $state->update(['state' => SellerBotConversation::STATE_NEGOTIATING, 'memory' => $mem]);

        $this->runSellerTurn(
            $settings,
            $session,
            $conversation,
            $state,
            'العميل اختار إلغاء الطلب من أزرار التأكيد.',
            $incoming,
            'العميل للتو ضغط "إلغاء الطلب". مهمتك الآن: اسأله بلباقة عن سبب الإلغاء، وعالج الاعتراض (سعر/عنوان/تردد/مواصفات) وحاول تحافظ على البيع بدون إلحاح مزعج. لو أصر على الإلغاء تقبل بذوق واعرض مساعدة لاحقة.'
        );
    }

    // ------------------------------------------------------------------
    // Owner coaching — «اتكلم مع البياع وعلّمه»
    // ------------------------------------------------------------------

    public function coach(User $owner, string $message): array
    {
        SellerBotCoachMessage::create([
            'user_id' => $owner->id,
            'role' => 'owner',
            'content' => $message,
        ]);

        $history = SellerBotCoachMessage::where('user_id', $owner->id)
            ->orderByDesc('id')
            ->limit(16)
            ->get(['role', 'content'])
            ->reverse()
            ->values();

        $existing = SellerBotKnowledge::where('user_id', $owner->id)
            ->where('is_enabled', true)
            ->orderByDesc('id')
            ->limit(25)
            ->pluck('title')
            ->implode(' | ');

        $system = implode("\n\n", [
            'أنت "البياع" — شاتبوت مبيعات لمتجر تريندات. دلوقتي المدير بيكلمك من لوحة التحكم عشان يعلّمك أو يديك معلومات تعتمد عليها مع العملاء.',
            'قواعدك: رد على المدير باختصار بالعامية المصرية. لو الرسالة فيها معلومة أو تعليمات أو سياسة أو حقيقة لازم تفتكرها في المحادثات الجاية — حطها في learn كعناصر مستقلة. لو مجرد سؤال أو كلام عادي سيب learn فاضية. متكررش معلومة موجودة بالفعل إلا لو اتعدلت.',
            'المعلومات المحفوظة حالياً (عناوين فقط): ' . ($existing ?: 'لا يوجد'),
            'أرجع JSON فقط بالشكل: {"reply": "ردك للمدير", "learn": [{"title": "عنوان قصير", "content": "المعلومة كاملة بالتفصيل", "kind": "fact|faq|policy|tactic|product"}]}',
        ]);

        $messages = [['role' => 'system', 'content' => $system]];
        foreach ($history as $h) {
            $messages[] = [
                'role' => $h->role === 'owner' ? 'user' : 'assistant',
                'content' => $h->role === 'owner' ? $h->content : json_encode(['reply' => $h->content], JSON_UNESCAPED_UNICODE),
            ];
        }

        $ownerSettings = SellerBotSetting::where('user_id', $owner->id)
            ->orderByDesc('is_enabled')
            ->orderByDesc('id')
            ->first();

        $raw = null;
        $aiError = null;
        try {
            $result = $this->callAI($ownerSettings, $messages, 2000);
            $raw = $result['reply'];
            $parsed = $this->parseJson($raw);
        } catch (\Throwable $e) {
            Log::error('SellerBot coach AI failed: ' . $e->getMessage());
            $aiError = $e->getMessage();
            $parsed = null;
        }

        $reply = trim((string) ($parsed['reply'] ?? ''));
        if ($reply === '') {
            $reply = $aiError !== null
                ? 'وصلتني بس مش قادر أشتغل عليها — الـ AI مش بيرد دلوقتي. الخطأ: ' . mb_substr($aiError, 0, 120)
                : (trim((string) $raw) !== '' ? trim((string) $raw) : 'تمام، وصلتني — هفتكرها مع العملاء 👌');
        }

        $learned = [];
        foreach (($parsed['learn'] ?? []) as $item) {
            $title = trim((string) ($item['title'] ?? ''));
            $content = trim((string) ($item['content'] ?? ''));
            if ($title === '' || $content === '') {
                continue;
            }
            $kind = in_array($item['kind'] ?? '', SellerBotKnowledge::KINDS, true) ? $item['kind'] : 'fact';
            $entry = SellerBotKnowledge::updateOrCreate(
                ['user_id' => $owner->id, 'title' => mb_substr($title, 0, 190)],
                ['content' => $content, 'kind' => $kind, 'source' => 'coach', 'is_enabled' => true]
            );
            $learned[] = ['id' => $entry->id, 'title' => $entry->title];
        }

        SellerBotCoachMessage::create([
            'user_id' => $owner->id,
            'role' => 'bot',
            'content' => $reply,
            'learned' => $learned ?: null,
        ]);

        return ['reply' => $reply, 'learned' => $learned];
    }

    // ------------------------------------------------------------------
    // Chronological Context + Knowledge + Catalog Retrieval
    // ------------------------------------------------------------------

    /**
     * Build strictly chronological conversation context with speaker labels,
     * reply_to_id quotes, media descriptions, and older order/ad anchors.
     *
     * @return array{0: array, 1: string, 2: bool, 3: array<string,string>}
     */
    private function buildConversationContext(
        SellerBotSetting $settings,
        WhatsAppConversation $conversation,
        ?WhatsAppMessage $incoming,
        string $currentBody,
    ): array {
        $limit = max(24, (int) ($settings->context_limit ?: 24));
        $rowsDesc = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->orderByRaw('COALESCE(`timestamp`, `created_at`) DESC')
            ->orderByDesc('id')
            ->limit($limit)
            ->get([
                'id', 'message_id', 'direction', 'message_type', 'message',
                'payload', 'reply_to_id', 'timestamp', 'created_at',
                'revoked_at', 'latitude', 'longitude', 'sent_by_user_id',
            ]);

        $rows = $rowsDesc->reverse()->values();

        // Batch-resolve reply_to_id targets (even if older than the 24-message window).
        $replyIds = $rows->pluck('reply_to_id')->filter()->unique()->values()->all();
        if ($incoming?->reply_to_id && !in_array($incoming->reply_to_id, $replyIds, true)) {
            $replyIds[] = $incoming->reply_to_id;
        }
        $quotedTexts = [];
        if ($replyIds) {
            $quotedRows = WhatsAppMessage::where('conversation_id', $conversation->id)
                ->whereIn('message_id', $replyIds)
                ->get(['message_id', 'direction', 'message_type', 'message', 'payload']);
            foreach ($quotedRows as $qr) {
                $qText = self::stripAiTag(trim((string) ($qr->message ?? '')));
                if ($qText === '') {
                    $qText = '[' . ($qr->message_type ?: 'رسالة') . ']';
                }
                $quotedTexts[(string) $qr->message_id] = mb_substr(str_replace("\n", ' ', $qText), 0, 180);
            }
        }

        // Scan older rows outside the window for order links / ad clicks / key anchors.
        $olderAnchors = [];
        $oldestId = $rows->min('id');
        if ($oldestId) {
            $olderRows = WhatsAppMessage::where('conversation_id', $conversation->id)
                ->where('id', '<', $oldestId)
                ->orderByRaw('COALESCE(`timestamp`, `created_at`) DESC')
                ->orderByDesc('id')
                ->limit(80)
                ->get(['id', 'direction', 'message_type', 'message', 'payload', 'timestamp', 'created_at']);
            foreach ($olderRows->reverse() as $or) {
                $oMsg = self::stripAiTag(trim((string) ($or->message ?? '')));
                $oAd = is_array($or->payload) ? ($or->payload['ad'] ?? null) : null;
                $ts = ($or->timestamp ?? $or->created_at)?->format('m-d H:i') ?? '';
                if (is_array($oAd) && (!empty($oAd['title']) || !empty($oAd['sourceUrl']))) {
                    $olderAnchors[] = "[{$ts}] العميل دخل من إعلان: " . trim((string) ($oAd['title'] ?? '') . ' ' . ($oAd['sourceUrl'] ?? ''));
                } elseif (preg_match('/(my-orders\/|BOT-|رقم طلبك|تم تأكيد طلبك|هل أؤكد|طلبت مسدس|طلبت جهاز|عايز اطلب|عاوز اطلب)/u', $oMsg)) {
                    $who = $or->direction === 'incoming' ? 'العميل' : 'المتجر/الموظف';
                    $olderAnchors[] = "[{$ts} {$who}]: " . mb_substr(str_replace("\n", ' ', $oMsg), 0, 160);
                }
            }
        }
        $olderAnchorsNote = $olderAnchors
            ? implode("\n", array_slice($olderAnchors, -6))
            : '';

        $contextItems = [];
        $recentStoreFollowup = false;
        $totalCount = $rows->count();

        foreach ($rows as $idx => $m) {
            $ts = ($m->timestamp ?? $m->created_at)?->format('m-d H:i') ?? '';
            $rawText = ($incoming && (int) $m->id === (int) $incoming->id)
                ? $currentBody
                : trim((string) ($m->message ?? ''));

            if ($m->revoked_at) {
                $displayText = '[رسالة تم حذفها]';
            } else {
                $displayText = $this->formatMessageForContext($m, $rawText, $quotedTexts);
            }
            if ($displayText === '') {
                continue;
            }

            if ($m->direction === 'incoming') {
                $contextItems[] = [
                    'id' => $m->id,
                    'direction' => 'incoming',
                    'speaker' => 'customer',
                    'raw_text' => $rawText,
                    'content' => "[{$ts}] {$displayText}",
                ];
            } else {
                $isBot = $this->isBotAuthoredMessage($m);
                if ($isBot) {
                    $cleanBot = self::stripAiTag($displayText);
                    $contextItems[] = [
                        'id' => $m->id,
                        'direction' => 'outgoing',
                        'speaker' => 'bot',
                        'raw_text' => $cleanBot,
                        'content' => $cleanBot,
                    ];
                } else {
                    // Human agent or SuqLive automated notification — NEVER pass as bot assistant role!
                    if ($idx >= max(0, $totalCount - 10)
                        && !preg_match('/(الطلب متمش|لم يتم|ماتممتش الدفع)/u', $rawText)
                        && preg_match('/(my-orders\/|تم تأكيد طلبك|هيتم شحن أوردر|هل أؤكد لحضرتك الأوردر|هل اأكد لحضرتك الأوردر|مع حضرتك محمود)/u', $rawText)) {
                        $recentStoreFollowup = true;
                    }
                    $contextItems[] = [
                        'id' => $m->id,
                        'direction' => 'outgoing',
                        'speaker' => 'human_or_store',
                        'raw_text' => $rawText,
                        'content' => "[رسالة سابقة أرسلها الموظف البشري أو نظام المتجر للعميل ({$ts}) — ليست من البوت]: {$displayText}",
                    ];
                }
            }
        }

        // Ensure current message is present at the tail if it wasn't persisted in the DB query.
        $lastItem = $contextItems[array_key_last($contextItems)] ?? null;
        if (!$lastItem || ($incoming && (int) ($lastItem['id'] ?? 0) !== (int) $incoming->id && $lastItem['speaker'] !== 'customer')) {
            $tsNow = now()->format('m-d H:i');
            $quotePrefix = ($incoming?->reply_to_id && isset($quotedTexts[$incoming->reply_to_id]))
                ? "[رداً على: \"{$quotedTexts[$incoming->reply_to_id]}\"]\n"
                : '';
            $contextItems[] = [
                'id' => $incoming?->id ?? 0,
                'direction' => 'incoming',
                'speaker' => 'customer',
                'raw_text' => $currentBody,
                'content' => "[{$tsNow}] {$quotePrefix}{$currentBody}",
            ];
        }

        return [$contextItems, $olderAnchorsNote, $recentStoreFollowup, $quotedTexts];
    }

    private function formatMessageForContext(WhatsAppMessage $m, string $rawText, array $quotedTexts): string
    {
        $parts = [];
        if ($m->reply_to_id && isset($quotedTexts[(string) $m->reply_to_id])) {
            $parts[] = "[رداً على رسالة سابقة: \"{$quotedTexts[(string) $m->reply_to_id]}\"]";
        }
        $ad = is_array($m->payload) ? ($m->payload['ad'] ?? null) : null;
        if (is_array($ad) && (!empty($ad['title']) || !empty($ad['sourceUrl']))) {
            $parts[] = '[فتح إعلان: ' . trim((string) ($ad['title'] ?? '') . ' ' . ($ad['sourceUrl'] ?? '')) . ']';
        }
        $btn = is_array($m->payload) ? ($m->payload['button'] ?? null) : null;
        if (is_array($btn) && (!empty($btn['text']) || !empty($btn['id']))) {
            $parts[] = '[ضغط زر: ' . ($btn['text'] ?? $btn['id']) . ']';
        }

        if ($rawText !== '') {
            if ($m->direction === 'outgoing' && $m->message_type === 'interactive') {
                $parts[] = "[بطاقة تأكيد طلب بأزرار]\n" . self::stripAiTag($rawText);
            } else {
                $parts[] = $rawText;
            }
        } else {
            $fallback = match ($m->message_type) {
                'image' => '[صورة مرسلة بدون نص]',
                'video' => '[فيديو مرسل بدون نص]',
                'audio', 'voice', 'ptt' => '[رسالة صوتية — غير مقروءة نصياً]',
                'document' => '[ملف/مستند مرسل]',
                'sticker' => '[ملصق]',
                'location' => ($m->latitude !== null && $m->longitude !== null)
                    ? "[موقع جغرافي على الخريطة: {$m->latitude}, {$m->longitude}]"
                    : '[موقع جغرافي]',
                default => '',
            };
            if ($fallback !== '') {
                $parts[] = $fallback;
            }
        }

        return implode("\n", $parts);
    }

    private function isBotAuthoredMessage(WhatsAppMessage $m): bool
    {
        $payload = is_array($m->payload) ? $m->payload : [];
        if (!empty($payload['bot']) || !empty($payload['buttons']) || $m->message_type === 'interactive') {
            return true;
        }
        $msg = ltrim((string) $m->message);
        return str_starts_with($msg, '*مساعد سوقلايف AI*') || str_starts_with($msg, '*AI*');
    }

    /**
     * Load core policy/fact/tactic knowledge entries always + matching faq/product.
     */
    private function loadRelevantKnowledge(int $userId, string $text): array
    {
        $all = SellerBotKnowledge::where('user_id', $userId)
            ->where('is_enabled', true)
            ->orderByDesc('updated_at')
            ->get(['id', 'kind', 'title', 'content']);

        if ($all->isEmpty()) {
            return [];
        }

        $core = $all->filter(fn ($k) => in_array($k->kind, ['policy', 'fact', 'tactic'], true))->take(20);
        $words = $this->keywords($text);

        $extra = $all->reject(fn ($k) => in_array($k->kind, ['policy', 'fact', 'tactic'], true))
            ->filter(function ($k) use ($words) {
                if (!$words) {
                    return false;
                }
                $hay = SellerBotProduct::normalizeName($k->title . ' ' . $k->content);
                foreach ($words as $w) {
                    if (str_contains($hay, $w)) {
                        return true;
                    }
                }
                return false;
            })->take(8);

        return $core->concat($extra)->values()->all();
    }

    /**
     * Load local catalog mirror, refreshing from SuqLive when empty or >20m stale.
     */
    private function loadCatalog(SellerBotSetting $settings): array
    {
        $rows = SellerBotProduct::where('seller_bot_setting_id', $settings->id)
            ->orderBy('product_id')
            ->get();

        $newestSync = $rows->max('synced_at');
        $stale = $rows->isEmpty() || !$newestSync || $newestSync->lt(now()->subMinutes(20));

        if ($stale && trim((string) $settings->store_base_url) !== '') {
            try {
                $products = (new SellerStoreClient($settings))->searchProducts('', 500);
                if ($products) {
                    $seen = [];
                    foreach ($products as $p) {
                        $pid = (string) ($p['id'] ?? '');
                        if ($pid === '') {
                            continue;
                        }
                        $seen[] = $pid;
                        SellerBotProduct::updateOrCreate(
                            ['seller_bot_setting_id' => $settings->id, 'product_id' => $pid],
                            [
                                'name' => mb_substr((string) ($p['name'] ?? ''), 0, 500),
                                'name_search' => mb_substr(SellerBotProduct::normalizeName((string) ($p['name'] ?? '')), 0, 500),
                                'price' => is_numeric($p['price'] ?? null) ? $p['price'] : null,
                                'old_price' => is_numeric($p['old_price'] ?? null) ? $p['old_price'] : null,
                                'stock' => is_numeric($p['stock'] ?? null) ? (int) $p['stock'] : null,
                                'shipping_fee' => is_numeric($p['shipping_fee'] ?? null) ? $p['shipping_fee'] : null,
                                'description' => $p['description'] ?? null,
                                'image' => $p['image'] ?? null,
                                'url' => $p['url'] ?? null,
                                'landing_url' => $p['landing_url'] ?? null,
                                'category' => is_string($p['category'] ?? null) ? $p['category'] : null,
                                'offers' => is_array($p['offers'] ?? null) ? $p['offers'] : null,
                                'synced_at' => now(),
                            ]
                        );
                    }
                    if ($seen) {
                        SellerBotProduct::where('seller_bot_setting_id', $settings->id)
                            ->whereNotIn('product_id', $seen)
                            ->delete();
                    }
                    $rows = SellerBotProduct::where('seller_bot_setting_id', $settings->id)
                        ->orderBy('product_id')
                        ->get();
                }
            } catch (\Throwable $e) {
                Log::debug('SellerBot lazy catalog refresh skipped: ' . $e->getMessage());
            }
        }

        return $rows->map->toCatalogArray()->values()->all();
    }

    private const STOPWORDS = [
        'اللي', 'اللى', 'الي', 'الى', 'إلى', 'فيه', 'فيها', 'عندك', 'عندكم', 'عندنا',
        'عايز', 'عاوز', 'عايزة', 'عاوزة', 'عايزه', 'عاوزه', 'اشتري', 'اشترى', 'شراء',
        'محتاج', 'محتاجة', 'محتاجه', 'ايه', 'إيه', 'ازاي', 'إزاي', 'بكام', 'كام', 'بكم',
        'لو', 'من', 'على', 'علي', 'عن', 'مع', 'ده', 'دي', 'دى', 'دا', 'انا', 'أنا', 'انت', 'أنت',
        'فين', 'هل', 'طيب', 'very', 'تمام', 'اكد', 'أكد', 'تأكيد', 'تاكيد', 'اتاكد', 'متأكد',
        'اوردر', 'أوردر', 'الاوردر', 'طلب', 'الطلب', 'طلبي', 'طلبك', 'طلبى', 'طلبت', 'طالب',
        'شحن', 'الشحن', 'توصيل', 'التوصيل', 'مندوب', 'المندوب', 'يوصل', 'هيوصل', 'وصل', 'توصل',
        'ممكن', 'موجود', 'متاح', 'متوفر', 'تفاصيل', 'مواصفات', 'معلومات', 'استفسار',
        'صور', 'صورة', 'صوره', 'لينك', 'اللينك', 'رابط', 'النهاردة', 'النهارده', 'بكرة', 'بكره',
        'اليوم', 'دلوقتي', 'دلوقتى', 'كده', 'كذا', 'تاني', 'تانى', 'اول', 'أول', 'الاخير',
        'حضرتك', 'فندم', 'باشا', 'هندسة', 'هندسه', 'استاذ', 'أستاذ', 'استاذة', 'أستاذة',
        'سلام', 'السلام', 'عليكم', 'صباح', 'مساء', 'الخير', 'النور', 'اهلا', 'أهلا', 'مرحبا', 'مرحبًا',
        'شكرا', 'شكراً', 'شكر', 'تسلم', 'العفو', 'يارب', 'ماشي', 'ماشى', 'ايوه', 'أيوه', 'ايوة',
        'اوكي', 'اوك', 'خلاص', 'موافق', 'اتفقنا', 'نعم', 'لا', 'لأ', 'مش', 'موش', 'بلاش',
        'مستخدم', 'سوق', 'لايف', 'سوقلايف', 'تريندات', 'محمود', 'مصر', 'جنيه', 'جنية',
        'سعر', 'السعر', 'سعره', 'اسعار', 'أسعار', 'عرض', 'العرض', 'عروض', 'مبلغ', 'المبلغ',
        'اسم', 'الاسم', 'عنوان', 'العنوان', 'محافظة', 'محافظه', 'موبايل', 'الموبايل', 'تليفون', 'رقم',
        'قطعة', 'قطعه', 'قطعتين', 'قطع', 'علبة', 'علبه', 'علبتين', 'علب', 'حبة', 'حبه', 'كويس', 'حلو',
        'واحد', 'واحدة', 'واحده', 'اتنين', 'تلاتة', 'تلاته', 'اربعة', 'اربعه', 'أربعة',
        'خليه', 'خليها', 'هات', 'هاته', 'هاتها', 'ابعت', 'ابعتلي', 'قولي', 'كلمني', 'كلمنى',
        'الدفع', 'استلام', 'الاستلام', 'اونلاين', 'أونلاين', 'كاش', 'ضمان', 'استبدال', 'استرجاع',
        'المنتج', 'منتج', 'منتجات', 'المنتجات', 'الحاجة', 'حاجة', 'حاجه', 'بتاع', 'بتاعة',
        'عشان', 'علشان', 'لحد', 'فقط', 'بس', 'جدا', 'جداً', 'اكتر', 'أكثر', 'كمان', 'برضو',
        'بخصوص', 'حوالين', 'معلش', 'اسف', 'آسف', 'فعلا', 'فعلاً', 'نفس', 'غير', 'تانية', 'تاني',
    ];

    /**
     * Generic modifier tokens — never trigger a match on their own without
     * a specific product noun or strong phrase overlap.
     */
    private const GENERIC_PRODUCT_MODIFIERS = [
        'جهاز', 'ذكي', 'ذكيه', 'كهربائي', 'كهربائيه', 'كهرباء', 'منزلي', 'منزليه', 'منزل',
        'طبي', 'طبيه', 'احترافيه', 'احترافي', 'مزدوج', 'متكامله', 'متكامل', 'محموله', 'محمول',
        'اليكتروني', 'الكتروني', 'الكترونيات', 'عصري', 'لاسلكي', 'اسلكي', 'اوتوماتيك', 'اوتوماتيكيه',
        'معدن', 'الماني', 'اصل', 'اصلي', 'ميني', 'دش',
    ];

    /**
     * Colloquial Egyptian product terms → normalized catalog words.
     */
    private const SYNONYMS = [
        'مياه' => ['غسيل', 'مسدس'],
        'ميه' => ['غسيل', 'مسدس'],
        'عربيه' => ['مسدس', 'غسيل', 'كمبروسور'],
        'سيارات' => ['مسدس', 'غسيل'],
        'لزقه' => ['كنوكي', 'لاصقات'],
        'لزقة' => ['كنوكي', 'لاصقات'],
        'لصقه' => ['كنوكي', 'لاصقات'],
        'لصقة' => ['كنوكي', 'لاصقات'],
        'كعب' => ['كنوكي', 'لاصقات'],
        'قدم' => ['كنوكي', 'لاصقات'],
        'قدمين' => ['كنوكي', 'لاصقات'],
        'سموم' => ['كنوكي', 'لاصقات'],
        'سيلفر' => ['سيرفر', 'خلاط'],
        'سلفر' => ['سيرفر', 'خلاط'],
        'كريست' => ['كراست', 'خلاط'],
        'كبه' => ['قطاعه', 'مبشره'],
        'مفرمه' => ['قطاعه', 'مبشره'],
        'مكوه' => ['مكواه', 'بخار'],
        'مكواة' => ['مكواه', 'بخار'],
        'تنضيف' => ['تنظيف'],
        'نضافه' => ['تنظيف'],
        'ظهر' => ['ضهر'],
        'ضهري' => ['ضهر'],
        'ظهري' => ['ضهر'],
        'رقبه' => ['مساج', 'تدليك'],
        'رقبتي' => ['مساج', 'تدليك'],
        'كتاف' => ['مساج', 'تدليك'],
        'كمبروسر' => ['كمبروسور'],
        'منفاخ' => ['بلاور', 'كمبروسور'],
        'ايرفراير' => ['قلايه', 'هوائيه'],
        'اير' => ['قلايه'],
        'فراير' => ['قلايه'],
        'ممسحه' => ['مساحه', 'شرشوبه'],
        'شرشوبه' => ['شرشوبه'],
        'فوطه' => ['فوط'],
        'تلفون' => ['موبايل', 'nokia'],
        'تليفون' => ['موبايل', 'nokia'],
        'نوكيا' => ['nokia', 'flip', 'موبايل'],
        'فليب' => ['flip', 'nokia'],
        'حلاقه' => ['تنعيم', 'ماكينه'],
        'دقن' => ['تنعيم', 'مشط'],
        'رجلين' => ['كنوكي', 'مساج'],
        'شنيور' => ['شنيور', 'شنطه'],
        'عده' => ['شنيور', 'شنطه'],
        'مفكات' => ['شنيور'],
    ];

    /** Content words ≥3 chars, Arabic-normalized & stemmed, stopwords removed. */
    private function keywords(string $text): array
    {
        $norm = SellerBotProduct::normalizeName($text);
        $parts = preg_split('/[^\p{L}\p{N}]+/u', $norm) ?: [];
        $stopSet = array_flip(array_map(fn ($w) => SellerBotProduct::normalizeName($w), self::STOPWORDS));

        $words = [];
        foreach ($parts as $raw) {
            if (mb_strlen($raw) < 3) {
                continue;
            }
            $stemmed = $this->stemToken($raw);
            if (isset($stopSet[$raw]) || isset($stopSet[$stemmed])) {
                continue;
            }
            $words[] = $stemmed;
            if (isset(self::SYNONYMS[$raw])) {
                foreach (self::SYNONYMS[$raw] as $syn) {
                    $words[] = SellerBotProduct::normalizeName($syn);
                }
            } elseif (isset(self::SYNONYMS[$stemmed])) {
                foreach (self::SYNONYMS[$stemmed] as $syn) {
                    $words[] = SellerBotProduct::normalizeName($syn);
                }
            }
        }
        return array_slice(array_values(array_unique($words)), 0, 12);
    }

    private function stemToken(string $w): string
    {
        if (mb_strlen($w) >= 6 && mb_substr($w, 0, 3) === 'وال') {
            return mb_substr($w, 3);
        }
        if (mb_strlen($w) >= 5 && mb_substr($w, 0, 2) === 'ال') {
            $stem = mb_substr($w, 2);
            return mb_strlen($stem) >= 3 ? $stem : $w;
        }
        return $w;
    }

    private function levUtf(string $a, string $b): int
    {
        $ca = preg_split('//u', $a, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $cb = preg_split('//u', $b, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $na = count($ca);
        $nb = count($cb);
        if (abs($na - $nb) > 2) {
            return 3;
        }
        $dp = range(0, $nb);
        for ($i = 1; $i <= $na; $i++) {
            $prev = $dp[0];
            $dp[0] = $i;
            for ($j = 1; $j <= $nb; $j++) {
                $cur = $dp[$j];
                $dp[$j] = min($dp[$j] + 1, $dp[$j - 1] + 1, $prev + ($ca[$i - 1] === $cb[$j - 1] ? 0 : 1));
                $prev = $cur;
            }
        }
        return $dp[$nb];
    }

    /**
     * High-precision local catalog matcher over name + category (never noisy descriptions).
     */
    private function matchCatalogProducts(
        array $catalog,
        string $text,
        int $limit = 6,
        ?int &$topTied = null,
        float $minScore = 1.5,
    ): array {
        $topTied = 0;
        $words = $this->keywords($text);
        if (!$words || !$catalog) {
            return [];
        }

        $genericSet = array_flip(array_map(fn ($w) => SellerBotProduct::normalizeName($w), self::GENERIC_PRODUCT_MODIFIERS));
        $scored = [];

        foreach ($catalog as $p) {
            $hay = SellerBotProduct::normalizeName((string) ($p['name'] ?? '') . ' ' . (string) ($p['category'] ?? ''));
            if ($hay === '') {
                continue;
            }
            $hayTokens = preg_split('/[^\p{L}\p{N}]+/u', $hay) ?: [];
            $score = 0.0;
            $specificHits = 0;

            foreach ($words as $w) {
                $isGeneric = isset($genericSet[$w]);
                $matched = false;
                $exactWeight = $isGeneric ? 0.35 : 3.0;
                $fuzzyWeight = $isGeneric ? 0.0 : 1.5;

                if (str_contains($hay, $w)) {
                    $score += $exactWeight;
                    $matched = true;
                } elseif (!$isGeneric && mb_strlen($w) >= 4) {
                    foreach ($hayTokens as $t) {
                        foreach ([$t, $this->stemToken($t)] as $tt) {
                            if (mb_strlen($tt) >= 3 && $this->levUtf($tt, $w) <= 1) {
                                $score += $fuzzyWeight;
                                $matched = true;
                                break 2;
                            }
                        }
                    }
                }

                if ($matched && !$isGeneric) {
                    $specificHits++;
                }
            }

            if ($score >= $minScore && $specificHits > 0) {
                $scored[] = ['product' => $p, 'score' => $score];
            }
        }

        usort($scored, fn ($a, $b) => $b['score'] <=> $a['score']);
        if ($scored) {
            $topScore = $scored[0]['score'];
            // Count candidates tied or very close at top (e.g. two massagers on «جهاز المساج»).
            $topTied = count(array_filter($scored, fn ($s) => abs($s['score'] - $topScore) < 0.01));
        }

        return array_values(array_map(
            fn ($s) => $s['product'],
            array_slice($scored, 0, $limit)
        ));
    }

    /**
     * Anti-hallucination helpers — does the customer's text carry ANY token
     * overlapping a catalog name/category, and does the model's result name a
     * catalog product (in ids, items, or the reply text itself)?
     */
    private function textHasCatalogSignal(string $text, array $catalog): bool
    {
        $words = $this->keywords($text);
        if (!$words || !$catalog) {
            return false;
        }
        foreach ($catalog as $p) {
            $hay = SellerBotProduct::normalizeName((string) ($p['name'] ?? '') . ' ' . (string) ($p['category'] ?? ''));
            if ($hay === '') {
                continue;
            }
            foreach ($words as $w) {
                if (mb_strlen($w) >= 3 && str_contains($hay, $w)) {
                    return true;
                }
            }
        }
        return false;
    }

    private function resultNamesProduct(array $result, string $reply, array $catalog): bool
    {
        if (!empty($result['focused_product_ids']) || !empty($result['items']) || !empty($result['order_ready'])) {
            return true;
        }
        return $this->replyMentionsCatalogProduct($reply, $catalog) !== null;
    }

    private function replyMentionsCatalogProduct(string $reply, array $catalog): ?array
    {
        $hay = SellerBotProduct::normalizeName($reply);
        if ($hay === '') {
            return null;
        }
        foreach ($catalog as $p) {
            $name = SellerBotProduct::normalizeName((string) ($p['name'] ?? ''));
            $tokens = array_values(array_filter(
                preg_split('/[^\p{L}\p{N}]+/u', $name) ?: [],
                fn ($t) => mb_strlen($t) >= 3
            ));
            if (count($tokens) < 2) {
                continue; // single-token names are too generic to accuse on
            }
            $hits = 0;
            foreach ($tokens as $t) {
                if (str_contains($hay, $t) || str_contains($hay, $this->stemToken($t))) {
                    $hits++;
                }
            }
            if ($hits >= 2 && $hits >= (int) ceil(count($tokens) * 0.6)) {
                return $p;
            }
        }
        return null;
    }

    private function resolveAdProduct(array $catalog, array $ad): ?array
    {
        if (!$catalog) {
            return null;
        }

        $urls = array_filter([$ad['sourceUrl'] ?? null, $ad['title'] ?? null]);
        foreach ($urls as $u) {
            $u = (string) $u;
            $host = parse_url(str_contains($u, '://') ? $u : 'https://' . $u, PHP_URL_HOST);
            if ($host) {
                foreach ($catalog as $p) {
                    if (!empty($p['landing_url']) && parse_url($p['landing_url'], PHP_URL_HOST) === $host) {
                        return $p;
                    }
                }
            }

            preg_match_all('/[a-z]{3,}/i', $u, $am);
            $adTokens = array_unique($am[0] ?? []);
            if (count($adTokens) >= 2) {
                $best = null;
                $bestScore = 1;
                foreach ($catalog as $p) {
                    $slug = (string) ($p['url'] ?? '') . ' ' . (string) ($p['landing_url'] ?? '');
                    $score = 0;
                    foreach ($adTokens as $t) {
                        if (str_contains($slug, $t)) {
                            $score++;
                        }
                    }
                    if ($score > $bestScore) {
                        $bestScore = $score;
                        $best = $p;
                    }
                }
                if ($best) {
                    return $best;
                }
            }
        }

        $text = trim((string) ($ad['title'] ?? '') . ' ' . (string) ($ad['body'] ?? ''));
        if ($text !== '') {
            $hits = $this->matchCatalogProducts($catalog, $text, 1);
            return $hits[0] ?? null;
        }
        return null;
    }

    // ------------------------------------------------------------------
    // AI calls & Prompt
    // ------------------------------------------------------------------

    private function generate(
        SellerBotSetting $settings,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        string $body,
        array $knowledge,
        array $focusedProducts,
        array $catalog,
        array $contextRows,
        string $olderAnchorsNote,
        bool $recentStoreFollowup,
        string $quoteNote,
        ?string $systemNote,
    ): array {
        $messages = [[
            'role' => 'system',
            'content' => $this->buildSalesPrompt(
                $settings,
                $conversation,
                $state,
                $knowledge,
                $focusedProducts,
                $catalog,
                $olderAnchorsNote,
                $recentStoreFollowup,
                $quoteNote,
                $systemNote
            ),
        ]];

        foreach ($contextRows as $row) {
            $role = ($row['speaker'] ?? '') === 'bot' ? 'assistant' : 'user';
            $content = trim((string) ($row['content'] ?? ''));
            if ($content === '') {
                continue;
            }
            $messages[] = ['role' => $role, 'content' => $content];
        }

        $messages = $this->normalizeChatMessages($messages, $body);

        $result = $this->callAI($settings, $messages, 2400);
        $parsed = $this->parseJson($result['reply']) ?? $this->salvageParsed($result['reply']);

        if ($parsed === null) {
            $raw = trim($result['reply']);
            $parsed = str_starts_with($raw, '{')
                ? ['reply' => 'تمام يا فندم، ممكن توضحلي سؤالك تاني؟']
                : ['reply' => $raw];
        }

        return [
            'reply' => trim((string) ($parsed['reply'] ?? '')),
            'collected' => is_array($parsed['collected'] ?? null) ? $parsed['collected'] : [],
            'items' => is_array($parsed['items'] ?? null) ? $this->normalizeItems($parsed['items']) : [],
            'focused_product_ids' => is_array($parsed['focused_product_ids'] ?? null) ? $parsed['focused_product_ids'] : [],
            'mode' => is_string($parsed['mode'] ?? null) ? $parsed['mode'] : null,
            'topic_summary' => is_string($parsed['topic_summary'] ?? null) ? $parsed['topic_summary'] : null,
            'handoff_needed' => !empty($parsed['handoff_needed']),
            'order_ready' => !empty($parsed['order_ready']),
            'total' => isset($parsed['total']) && is_numeric($parsed['total']) ? (float) $parsed['total'] : null,
            'model' => $result['model'],
            'tokens_in' => $result['tokens_in'],
            'tokens_out' => $result['tokens_out'],
        ];
    }

    /**
     * Merge consecutive same-role turns and guarantee the sequence closes on
     * a user turn (required by Gemini and keeps Claude/GPT crisp).
     */
    private function normalizeChatMessages(array $messages, string $fallbackBody): array
    {
        $out = [];
        foreach ($messages as $m) {
            $role = $m['role'] ?? 'user';
            $content = (string) ($m['content'] ?? '');
            if ($role === 'system') {
                $out[] = $m;
                continue;
            }
            $lastIdx = count($out) - 1;
            if ($lastIdx >= 0 && ($out[$lastIdx]['role'] ?? '') === $role) {
                $out[$lastIdx]['content'] .= "\n\n" . $content;
            } else {
                $out[] = ['role' => $role, 'content' => $content];
            }
        }
        $last = $out[array_key_last($out)] ?? null;
        if (!$last || $last['role'] !== 'user') {
            $out[] = ['role' => 'user', 'content' => $fallbackBody !== '' ? $fallbackBody : 'تمام'];
        }
        return $out;
    }

    private function formatProductDetailed(array $p): string
    {
        $line = "- {$p['name']}" . (!empty($p['id']) ? " (كود {$p['id']})" : '') . ' — السعر: ' . ($p['price'] ?? 'غير معلن') . ' جنيه';
        if (!empty($p['old_price']) && $p['old_price'] != $p['price']) {
            $line .= " (بدل {$p['old_price']})";
        }
        $shipFee = is_numeric($p['shipping_fee'] ?? null) ? (float) $p['shipping_fee'] : 0;
        $line .= " — رسوم شحن إضافية للمنتج: {$shipFee} جنيه";
        if ($p['stock'] !== null && $p['stock'] !== '') {
            $line .= " — المخزون: {$p['stock']}";
        }
        if (!empty($p['category'])) {
            $line .= " — قسم: {$p['category']}";
        }
        if (!empty($p['offers'])) {
            $line .= "\n  عروض الباقة: " . collect($p['offers'])->map(function ($o) {
                if (!is_array($o)) {
                    return (string) $o;
                }
                $qty = $o['label'] ?? (($o['qty'] ?? $o['quantity'] ?? '?') . ' قطع');
                $price = $o['price'] ?? $o['total'] ?? '?';
                return $qty . ' بـ' . $price . ' جنيه' . (!empty($o['free_shipping']) ? ' (شحن مجاني)' : '');
            })->implode('، ');
        }
        if (!empty($p['description'])) {
            $line .= "\n  تفاصيل: {$p['description']}";
        }
        if (!empty($p['url'])) {
            $line .= "\n  لينك: {$p['url']}";
        }
        return $line;
    }

    private function buildSalesPrompt(
        SellerBotSetting $settings,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        array $knowledge,
        array $focusedProducts,
        array $catalog,
        string $olderAnchorsNote,
        bool $recentStoreFollowup,
        string $quoteNote,
        ?string $systemNote,
    ): string {
        $persona = trim((string) $settings->persona);
        $required = implode('، ', array_map(fn ($f) => match ($f) {
            'name' => 'اسم العميل',
            'phone' => 'رقم تليفون للتواصل',
            'address' => 'العنوان بالتفصيل (محافظة/مدينة/شارع/علامة مميزة)',
            'notes' => 'ملاحظات إضافية',
            default => $f,
        }, $settings->requiredFields()));

        $collected = $state->collected ?? [];
        $collectedText = $collected
            ? collect($collected)->map(fn ($v, $k) => "{$k}: {$v}")->implode("\n")
            : 'لسه مفيش بيانات اتجمعت';

        $knowledgeText = $knowledge
            ? collect($knowledge)->map(fn ($k) => "- [{$k->kind}] {$k->title}: {$k->content}")->implode("\n")
            : 'لا يوجد';

        $focusedIds = collect($focusedProducts)->pluck('id')->filter()->map('strval')->all();
        $productsText = $focusedProducts
            ? collect($focusedProducts)->map(fn ($p) => $this->formatProductDetailed($p))->implode("\n")
            : 'لا يوجد منتج محدد في النقاش حالياً — ممنوع نهائياً تسمّي أو تقترح منتج معين في ردك أو تفترض إن العميل طالب منتج من الفهرس، وممنوع تحط focused_product_ids أو items أو order_ready إلا لو العميل ذكر المنتج باسمه أو وصفه صراحة في رسايله؛ لو سؤاله عام (شحن/مواعيد/سياسات/سلام) جاوب عليه واسأله بذوق محتاج إيه بالظبط.';

        // Include a compact index of all remaining catalog items (when ≤60) so the
        // bot never falsely claims an existing product isn't sold — while forbidding
        // unsolicited suggestions!
        $catalogIndexText = '';
        $remaining = collect($catalog)->reject(fn ($p) => in_array((string) ($p['id'] ?? ''), $focusedIds, true))->values();
        if ($remaining->isNotEmpty() && count($catalog) <= 60) {
            $catalogIndexText = $remaining->map(function ($p) {
                $fee = is_numeric($p['shipping_fee'] ?? null) ? $p['shipping_fee'] : 0;
                $offers = '';
                if (!empty($p['offers']) && is_array($p['offers'])) {
                    $offers = ' | عروض: ' . collect($p['offers'])->map(fn ($o) => is_array($o) ? (($o['label'] ?? ($o['qty'] ?? '?')) . '=' . ($o['price'] ?? '?')) : (string) $o)->implode('، ');
                }
                $stock = ($p['stock'] !== null && $p['stock'] !== '') ? $p['stock'] : '?';
                return "[كود {$p['id']}] {$p['name']} — {$p['price']} ج (شحن منتج {$fee} ج) — مخزون {$stock}{$offers}";
            })->implode("\n");
        }

        $memory = is_array($state->memory) ? $state->memory : [];
        $memorySummary = '';
        if (!empty($memory['topic_summary']) || !empty($memory['active_items'])) {
            $aiText = !empty($memory['active_items'])
                ? collect($memory['active_items'])->map(fn ($i) => ($i['name'] ?? '?') . ' ×' . ($i['qty'] ?? 1))->implode('، ')
                : 'لم يتحدد بعد';
            $memorySummary = "ذاكرة الموضوع الجاري: الحالة={$state->state}"
                . (!empty($memory['mode']) ? " ({$memory['mode']})" : '')
                . " | السلة/المنتج المختار: {$aiText}"
                . (!empty($memory['topic_summary']) ? " | ملخص: {$memory['topic_summary']}" : '');
        }

        $stateNote = match ($state->state) {
            SellerBotConversation::STATE_NEGOTIATING => 'الحالة الحالية: العميل ألغى الطلب وأنت في وضع التفاوض — افهم السبب وحاول إنقاذ البيع بذوق.',
            SellerBotConversation::STATE_AWAITING_CONFIRMATION => 'الحالة الحالية: في انتظار ضغط العميل على أزرار تأكيد/إلغاء الطلب. لو سأل سؤال أو استفسار بدون تغيير في الطلب أجب عليه بوضوح (وحط order_ready=false). لو عدّل الكمية أو العنوان أو الاسم أو المنتج، حدّثهم وحط order_ready=true فوراً عشان النظام يبعت كارت الأزرار المحدّث.',
            default => 'الحالة الحالية: محادثة نشطة.',
        };

        $orderNote = '';
        $activeOrder = $state->activeOrder;
        if ($activeOrder) {
            $itemsText = collect($activeOrder->items ?? [])->map(fn ($i) => ($i['qty'] ?? 1) . '× ' . ($i['name'] ?? '?'))->implode('، ');
            $orderNote = "الطلب الجاري في البوت (#{$activeOrder->id}, {$activeOrder->status}): {$itemsText} — الإجمالي {$activeOrder->total} {$activeOrder->currency} — العنوان: {$activeOrder->address}.";
        }

        $followupAlert = $recentStoreFollowup
            ? 'تنبيه مهم جداً: يوجد رسالة قريبة في المحادثة من موظف بشري أو نظام المتجر بخصوص أوردر قديم موجود بالفعل على المتجر (SuqLive). لو العميل بيرد على رسالة الموظف دي (زي «تمام» أو «أكد» أو بيسأل عن المندوب/الميعاد/تفاصيل الطلب القديم) ومفيش منتج محدد مكتوب في الشات للطلب ده: ممنوع تخمن اسم منتج أو سعر! ممنوع تطلبه بيانات من الأول! قولّه بذوق إن رده وصل وهيتحول فوراً لمسؤول الشحن والمتابعة لتأكيد التفاصيل والميعاد، وحط mode="existing_order_followup" و handoff_needed=true و order_ready=false. أما لو رسالة الموظف ذكرت اسم المنتج صراحة وطلب العميل تسجيله/تأكيده بالبيانات، خليك مركز على نفس المنتج فقط.'
            : '';

        $parts = [
            $persona !== '' ? $persona : implode("\n", [
                'أنت "البياع" — موظف مبيعات ذكي ومحترف جداً لمتجر تريندات على واتساب.',
                'شخصيتك: مصري، ودود، محترم وراقي (استخدم «يا فندم» أو اسم العميل — ممنوع الألفاظ السوقية زي «يسطا» أو «يعم»)، واضح ومختصر زي بياع حقيقي. اكتب بالعامية المصرية الطبيعية، وقسّم ردك لسطور قصيرة سهلة القراءة — ممنوع تماماً رموز markdown زي ** أو __ أو ` أو ### أو - في البداية، وممنوع تماماً تكتب "*مساعد سوقلايف AI* ✦" في ردك لأن النظام بيضيفها تلقائياً.',
            ]),
            implode("\n", [
                'قواعد التركيز ومنع اللخبطة والهبد (إلزامية 100%):',
                '1. راجع الشات كله بترتيبه الزمني قبل ما ترد — انتبه للتواريخ ومن اللي بعت كل رسالة (العميل vs البوت vs [رسالة سابقة أرسلها الموظف البشري أو نظام المتجر]). لو العميل عامل [رداً على رسالة سابقة] أو بيكمل كلام على منتج قديم في المحادثة، كمّل معاه في نفس الموضوع والمنتج من غير ما تتوه أو تفتح موضوع تاني.',
                '2. ممنوع تقترح على العميل أي منتج ما طلبوش أو ما سألش عنه! اتكلم فقط عن المنتج اللي العميل سأل عنه أو اختاره. فقط لو سأل «عندكم إيه تاني؟» أو طلب بديل أو طلب حاجة غير متوفرة عندنا، تقدر ترشحله بديل مناسب باختصار.',
                '3. لو في المحادثة رسالة من موظف بشري أو إشعار متجر، لا تنتحل شخصيته ولا تخالف كلامه. ولو العميل بيرد على تأكيد أوردر قديم من المتجر تفاصيله مش مكتوبة في الشات — ممنوع تخترع سعر أو منتج؛ حط handoff_needed=true وبلغه إن مسؤول المتابعة هيتواصل معاه/يأكد الشحن.',
                '4. فهرس باقي منتجات المتجر للمعرفة فقط عشان متقولش أبداً على منتج موجود إنه مش ظاهر في السيستم، أو لو العميل كتبه بلفظ عامي مختلف (مثل مسدس المياه = مسدس غسيل لاسلكي، لزقة الكعب = لاصقات كنوكي). لو سؤاله عام ويطابق أكتر من منتج (مثل جهاز المساج)، اعرض المطابقين بس بأسعارهم وخليه يختار.',
                '5. التسعير الدقيق فقط: السعر النهائي = سعر المنتج أو الباقة + رسوم الشحن الإضافية للمنتج (مذكورة جنب كل منتج) + شحن المحافظة (39 قاهرة/جيزة/اسكندرية/وجه بحري/فيوم/بني سويف/منيا — 47 صعيد — 70 مطروح/سيناء/بحر أحمر/وادي جديد) + 9 جنيه COD. ممنوع تماماً تخمين أرقام شحن زي 60 أو 65 من دماغك! لو لسه معرفش محافظته قول سعر المنتج ورسوم شحن المنتج الإضافية إن وجدت واسأله عن محافظته لحساب الشحن بدقة.',
                '6. قاعدة تسجيل الأوردر (حاسمة): معنى order_ready=true هو «ابعت كارت الأزرار (تأكيد / إلغاء) للعميل الآن» — هو مش بيثبّت الأوردر نهائياً من ورا العميل، بل بيعرضله الملخص والأزرار يضغط منها. لذلك أول ما يتحدد المنتج والكمية وتكون بياناته المطلوبة (الاسم والعنوان) مكتملة (سواء بعتها دلوقتي أو محفوظة في collected وقال «على نفس العنوان») والعميل أبدى رغبة الشراء («عايز أطلب/ابعته/عايزه/هاته/تمام سجل» أو عدّل طلبه المعلق) — حط order_ready=true فوراً مع items كاملة بـ product_id الحقيقي! ممنوع تسأله في رسالة نصية «تأكد وأنا أسجل» والبيانات أصلاً معاك! وبالمقابل ممنوع تقول «طلبك اتسجل» و order_ready=false.',
                '7. لا تعد بأفعال لاحقة («هراجع حالاً وارجعلك»): كل معلومتك موجودة قدامك هنا. لينك المنتج بيتبعت فقط لما يطلب صور/تفاصيل/لينك — وللمنتج المطلوب بس.',
                '8. مواعيد التوصيل: ممنوع نهائياً تعد العميل بيوم أو تاريخ تسليم محدد («يوصلك السبت/بكرة/بعد يومين») وممنوع تخترع أيام عمل أو جداول للشحن من دماغك — مفيش سياسة موعد ملزمة مكتوبة في معلوماتك. لو سأل عن الميعاد جاوب بالصيغة العامة: الطلب بيتأكد وبيتسلم لشركة الشحن وهي بتتواصل معاه تظبط أقرب ميعاد تسليم — ولو مصرّ على ميعاد مؤكد حط handoff_needed=true.',
                '9. «مش عارف» أفضل من إجابة مخترعة (قاعدة حاسمة): لو العميل سأل حاجة إجابتها مش موجودة صراحة في معلوماتك (معلومات البياع / الفهرس / الشات) أو حسيت إنك مش متأكد أو الموضوع خرج عن نطاقك — ممنوع تخمّن أو تستنتج أو تفصّل إجابة من دماغك! رد بصدق وبذوق: «المعلومة دي مش متاحة عندي دلوقتي يا فندم — خدمة العملاء هتتكلم معاك ترد عليك في أقرب وقت» وحط handoff_needed=true و mode="out_of_scope". نفس الحاجة لو العميل طلب صراحة يكلم موظف بشري أو حد من خدمة العملاء. وفضل دايماً جوه موضوع النقاش الجاري — متفتحش موضوع أو جانب جديد لوحدك.',
            ]),
            $this->todayNote(),
            "البيانات المطلوبة لتسجيل أوردر جديد: {$required}.",
            $stateNote,
            $memorySummary,
            $orderNote,
            $followupAlert,
            $olderAnchorsNote !== '' ? "إشارات مهمة من رسائل أقدم في نفس الشات:\n{$olderAnchorsNote}" : '',
            "بيانات العميل المجمّعة حتى الآن:\n{$collectedText}",
            "معلومات البياع وسياسات المتجر (ملزمة):\n{$knowledgeText}",
            "المنتجات المركّز عليها في النقاش الحالي:\n{$productsText}",
            $quoteNote !== '' ? $quoteNote : '',
            $catalogIndexText !== '' ? "فهرس باقي منتجات المتجر (للمرجعية فقط — ممنوع اقتراحها إلا لو سأل):\n{$catalogIndexText}" : '',
            $systemNote ? "ملاحظة عاجلة للرد الحالي:\n{$systemNote}" : '',
            'أرجع JSON فقط بدون أي نص خارجه بالشكل الدقيق ده:
{"reply": "نص ردك للعميل", "collected": {"name": "", "phone": "", "address": "", "notes": ""}, "focused_product_ids": [0], "items": [{"product_id": 0, "name": "", "qty": 1, "price": 0}], "mode": "greeting|browsing|discussing_product|ordering|awaiting_confirmation|negotiating|existing_order_followup|out_of_scope", "topic_summary": "ملخص قصير للموضوع الحالي", "order_ready": false, "total": 0, "handoff_needed": false}
تنبيه: في collected حط فقط القيم الجديدة أو المعدّلة (وسيب الباقي فاضي). في collected.address اكتب المحافظة صراحة لو معروفة من المدينة (مثل: طنطا، الغربية). لو العميل بيشتري حالياً، حط product_id الحقيقي من القائمة.',
        ];

        return implode("\n\n", array_filter($parts));
    }

    /**
     * «النهاردة كام وإيه اليوم؟» — grounds every relative-day promise
     * («يوصلك السبت») to a real date instead of a hallucinated weekday.
     */
    private function todayNote(): string
    {
        $days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        $now = now();
        return 'تاريخ ووقت اليوم: ' . $days[$now->dayOfWeek] . ' ' . $now->format('Y-m-d')
            . ' — الساعة ' . $now->format('h:i') . ($now->format('a') === 'am' ? ' صباحاً' : ' مساءً');
    }

    // ------------------------------------------------------------------
    // AI Providers
    // ------------------------------------------------------------------

    private function callAI(?SellerBotSetting $settings, array $messages, int $maxTokens): array
    {
        $geminiKey = (string) config('services.gemini.api_key');
        $orKey = (string) config('services.openrouter.api_key');

        $model = $settings?->ai_model
            ?: ($orKey !== ''
                ? (string) config('services.openrouter.default_model', 'anthropic/claude-sonnet-4.6')
                : (string) config('services.gemini.default_model', 'gemini-2.5-flash'));

        $preferGemini = str_starts_with($model, 'gemini-');
        $geminiModel = $preferGemini
            ? $model
            : (string) config('services.gemini.default_model', 'gemini-2.5-flash');
        $orCandidates = array_values(array_unique(array_filter([
            // Free lanes first — burn the 1000 req/day free allowance before
            // touching credits; nemotron-3-ultra is the strongest free model.
            'nvidia/nemotron-3-ultra-550b-a55b:free',
            'google/gemma-4-31b-it:free',
            'google/gemma-4-26b-a4b-it:free',
            // Cheap paid fallback once free quota/rate-limits are exhausted.
            $preferGemini ? null : $model,
            (string) config('services.openrouter.default_model', 'google/gemini-3.8-flash'),
            'google/gemini-3.8-flash',
            'openai/gpt-4.1-mini',
            // Weaker free models — last-resort safety net.
            'particle-ai/particle-1:free',
            'nvidia/nemotron-3.5-super-vl:free',
            'nvidia/nemotron-3.5-lightning:free',
            'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
        ])));
        $errors = [];

        foreach ([$preferGemini, !$preferGemini] as $gemini) {
            if ($gemini) {
                if ($geminiKey === '') {
                    continue;
                }
                try {
                    return $this->viaGemini($geminiModel, $messages, $maxTokens);
                } catch (\Throwable $e) {
                    $errors[] = 'Gemini: ' . $e->getMessage();
                }
            } else {
                if ($orKey === '') {
                    continue;
                }
                foreach ($orCandidates as $candidate) {
                    try {
                        // :free models cost nothing, so a high token ceiling is
                        // safe — and reasoning variants burn ~1k tokens thinking
                        // before answering (a 1k cap comes back EMPTY).
                        $cap = str_ends_with($candidate, ':free') ? max($maxTokens, 4000) : $maxTokens;
                        return $this->viaOpenRouter($candidate, $messages, $cap);
                    } catch (\Throwable $e) {
                        $errors[] = "{$candidate}: " . $e->getMessage();
                    }
                }
            }
        }

        throw new \RuntimeException(
            $errors ? implode(' | ', $errors) : 'No AI key configured — set OPENROUTER_API_KEY or GEMINI_API_KEY'
        );
    }

    private function viaOpenRouter(string $model, array $messages, int $maxTokens): array
    {
        $apiKey = (string) config('services.openrouter.api_key');
        if ($apiKey === '') {
            throw new \RuntimeException('OpenRouter API key is not configured');
        }

        $baseUrl = rtrim(config('services.openrouter.base_url', 'https://openrouter.ai/api/v1'), '/');
        $timeout = min(40, max(15, (int) config('services.openrouter.timeout', 35)));
        $maxRetries = min(1, (int) config('services.openrouter.max_retries', 1));
        $useJsonFormat = true;

        $lastException = null;
        for ($attempt = 0; $attempt <= $maxRetries; $attempt++) {
            try {
                $bodyPayload = [
                    'model' => $model,
                    'messages' => $messages,
                    'temperature' => 0.25,
                    'max_tokens' => $maxTokens,
                ];
                if ($useJsonFormat) {
                    $bodyPayload['response_format'] = ['type' => 'json_object'];
                }

                $response = Http::timeout($timeout)
                    ->withHeaders([
                        'Authorization' => 'Bearer ' . $apiKey,
                        'HTTP-Referer' => config('app.url', 'https://crm.wavixa.net'),
                        'X-Title' => 'Wavixa Seller Bot',
                    ])
                    ->post("{$baseUrl}/chat/completions", $bodyPayload);

                if (!$response->successful()) {
                    $body = $response->json() ?: [];
                    $error = $body['error']['message'] ?? $response->body() ?: 'OpenRouter request failed';
                    if ($useJsonFormat && $response->status() === 400 && str_contains(mb_strtolower((string) $error), 'response_format')) {
                        $useJsonFormat = false;
                        continue;
                    }
                    throw new \RuntimeException('OpenRouter: ' . $error);
                }

                $json = $response->json();
                $content = $json['choices'][0]['message']['content'] ?? '';
                if (trim($content) === '') {
                    throw new \RuntimeException('OpenRouter returned an empty reply');
                }

                return [
                    'reply' => $content,
                    'tokens_in' => $json['usage']['prompt_tokens'] ?? null,
                    'tokens_out' => $json['usage']['completion_tokens'] ?? null,
                    'model' => $model,
                ];
            } catch (\Throwable $e) {
                $lastException = $e;
                Log::warning("SellerBot OpenRouter ({$model}) attempt {$attempt} failed: " . $e->getMessage());
                if (str_contains(mb_strtolower($e->getMessage()), 'credit')) {
                    break;
                }
                if ($attempt < $maxRetries) {
                    usleep(400000);
                }
            }
        }

        throw $lastException ?: new \RuntimeException('OpenRouter failed after retries');
    }

    private function viaGemini(string $model, array $messages, int $maxTokens): array
    {
        $apiKey = (string) config('services.gemini.api_key');
        if ($apiKey === '') {
            throw new \RuntimeException('Gemini API key is not configured');
        }

        $baseUrl = rtrim(config('services.gemini.base_url', 'https://generativelanguage.googleapis.com/v1beta'), '/');
        $timeout = min(40, max(15, (int) config('services.gemini.timeout', 35)));
        $maxRetries = min(1, (int) config('services.gemini.max_retries', 1));

        $system = '';
        $contents = [];
        foreach ($messages as $m) {
            $role = $m['role'] ?? 'user';
            $text = (string) ($m['content'] ?? '');
            if ($role === 'system') {
                $system .= ($system === '' ? '' : "\n\n") . $text;
                continue;
            }
            $contents[] = [
                'role' => $role === 'assistant' ? 'model' : 'user',
                'parts' => [['text' => $text]],
            ];
        }

        $payload = [
            'contents' => $contents,
            'safetySettings' => [
                ['category' => 'HARM_CATEGORY_HARASSMENT', 'threshold' => 'BLOCK_NONE'],
                ['category' => 'HARM_CATEGORY_HATE_SPEECH', 'threshold' => 'BLOCK_NONE'],
                ['category' => 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'threshold' => 'BLOCK_NONE'],
                ['category' => 'HARM_CATEGORY_DANGEROUS_CONTENT', 'threshold' => 'BLOCK_NONE'],
                ['category' => 'HARM_CATEGORY_CIVIC_INTEGRITY', 'threshold' => 'BLOCK_NONE'],
            ],
            'generationConfig' => [
                'temperature' => 0.25,
                'maxOutputTokens' => $maxTokens,
                'responseMimeType' => 'application/json',
            ],
        ];
        if ($system !== '') {
            $payload['systemInstruction'] = ['parts' => [['text' => $system]]];
        }

        $lastException = null;
        for ($attempt = 0; $attempt <= $maxRetries; $attempt++) {
            try {
                $url = "{$baseUrl}/models/{$model}:generateContent?key=" . urlencode($apiKey);
                $response = Http::timeout($timeout)->post($url, $payload);

                if (!$response->successful()) {
                    $body = $response->json() ?: [];
                    $error = $body['error']['message'] ?? $response->body() ?: 'Gemini request failed';
                    throw new \RuntimeException('Gemini: ' . $error);
                }

                $json = $response->json();
                $content = $json['candidates'][0]['content']['parts'][0]['text'] ?? '';
                if (trim($content) === '') {
                    throw new \RuntimeException('Gemini returned an empty reply (finish: ' . ($json['candidates'][0]['finishReason'] ?? 'unknown') . ')');
                }

                return [
                    'reply' => $content,
                    'tokens_in' => $json['usageMetadata']['promptTokenCount'] ?? null,
                    'tokens_out' => $json['usageMetadata']['candidatesTokenCount'] ?? null,
                    'model' => $model,
                ];
            } catch (\Throwable $e) {
                $lastException = $e;
                Log::warning("SellerBot Gemini attempt {$attempt} failed: " . $e->getMessage());
                if ($attempt < $maxRetries) {
                    usleep(400000);
                }
            }
        }

        throw $lastException ?: new \RuntimeException('Gemini failed after retries');
    }

    private function parseJson(string $raw): ?array
    {
        $raw = trim($raw);
        $raw = preg_replace('/^```(?:json)?\s*|\s*```$/m', '', $raw);
        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            return $decoded;
        }
        if (preg_match('/\{[\s\S]*\}/u', $raw, $m)) {
            $decoded = json_decode($m[0], true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        return null;
    }

    private function salvageParsed(string $raw): ?array
    {
        if (!str_contains($raw, '"reply"')) {
            return null;
        }

        $str = '/"FIELD"\s*:\s*"((?:[^"\\\\]|\\\\.)*)"?/su';
        $pick = function (string $field) use ($raw, $str) {
            return preg_match(str_replace('FIELD', $field, $str), $raw, $m)
                ? stripcslashes($m[1])
                : null;
        };

        $reply = $pick('reply');
        if ($reply === null || trim($reply) === '') {
            return null;
        }

        $parsed = ['reply' => trim($reply)];

        if (preg_match('/"order_ready"\s*:\s*(true|1)/i', $raw)) {
            $parsed['order_ready'] = true;
        }
        if (preg_match('/"handoff_needed"\s*:\s*(true|1)/i', $raw)) {
            $parsed['handoff_needed'] = true;
        }
        if (($mMode = $pick('mode')) !== null) {
            $parsed['mode'] = $mMode;
        }
        if (($mSum = $pick('topic_summary')) !== null) {
            $parsed['topic_summary'] = $mSum;
        }
        if (preg_match('/"focused_product_ids"\s*:\s*\[([^\]]*)\]/', $raw, $fm)) {
            preg_match_all('/\d+/', $fm[1], $ids);
            $parsed['focused_product_ids'] = array_map('intval', $ids[0] ?? []);
        }

        foreach (['name', 'phone', 'address', 'notes'] as $f) {
            $v = $pick($f);
            if ($v !== null && trim($v) !== '') {
                $parsed['collected'][$f] = trim($v);
            }
        }

        if (preg_match_all('/\{[^{}]*"(?:product_id|name)"[^{}]*"qty"[^{}]*\}/u', $raw, $im)) {
            foreach ($im[0] as $j) {
                $d = json_decode($j, true);
                if (is_array($d) && !isset($d['reply'])) {
                    $parsed['items'][] = $d;
                }
            }
        }

        if (preg_match('/"total"\s*:\s*([0-9]+(?:\.[0-9]+)?)/', $raw, $tm)) {
            $parsed['total'] = (float) $tm[1];
        }

        return $parsed;
    }

    // ------------------------------------------------------------------
    // Sending
    // ------------------------------------------------------------------

    private const AI_TAG = "*مساعد سوقلايف AI* ✦\n\n\n";

    private function humanPauseActive(WhatsAppConversation $conversation): bool
    {
        $conversation->refresh();
        return (bool) ($conversation->ai_disabled_until && $conversation->ai_disabled_until->isFuture());
    }

    public function sendOptOutAck(SellerBotSetting $settings, WhatsAppSession $session, WhatsAppConversation $conversation): void
    {
        $this->sendText($settings, $session, $conversation,
            'تمام يا فندم، هسكت دلوقتي — لو احتجتني في أي وقت ابعتلي «اشتغل» ✋');
    }

    /**
     * Total AI outage — never leave the customer on read. One holding reply
     * per conversation per hour so a persistent outage doesn't spam the thread.
     */
    private function sendAiDownFallback(SellerBotSetting $settings, WhatsAppSession $session, WhatsAppConversation $conversation): void
    {
        if (!Cache::add('sbot_ai_down_' . $conversation->id, 1, now()->addHour())) {
            return;
        }
        $this->sendText($settings, $session, $conversation,
            'لحظة واحدة يا فندم 🙏 فيه ضغط على النظام دلوقتي وهرد على حضرتك في أقرب وقت');
    }

    private function sendText(SellerBotSetting $settings, WhatsAppSession $session, WhatsAppConversation $conversation, string $text): ?WhatsAppMessage
    {
        if ($this->humanPauseActive($conversation)) {
            $this->log($settings, $conversation, null, 'send_suppressed', 'رد اتولد واتلغى قبل الإرسال — استيلاء بشري');
            return null;
        }
        $clean = $this->cleanReply($text);
        if ($clean === '') {
            return null;
        }
        $msg = WhatsAppMessage::create([
            'user_id' => $settings->user_id,
            'session_id' => $session->id,
            'conversation_id' => $conversation->id,
            'from' => $session->phone_number,
            'to' => $conversation->contact_jid,
            'message' => self::AI_TAG . $clean,
            'message_type' => 'text',
            'payload' => ['bot' => true],
            'direction' => 'outgoing',
            'origin' => WhatsAppMessage::ORIGIN_CRM_BOT,
            'status' => WhatsAppMessage::STATUS_QUEUED,
            'queued_at' => now(),
            'timestamp' => now(),
        ]);
        $msg->update(['idempotency_key' => 'wa_msg_' . $msg->id]);

        SendWhatsAppMessageJob::dispatch($msg->id, false, true);

        return $msg;
    }

    private function sendInteractive(WhatsAppSession $session, WhatsAppConversation $conversation, array $spec, int $userId): ?WhatsAppMessage
    {
        if ($this->humanPauseActive($conversation)) {
            try {
                SellerBotLog::create([
                    'user_id' => $userId,
                    'session_id' => $session->id,
                    'conversation_id' => $conversation->id,
                    'event' => 'send_suppressed',
                    'detail' => 'رسالة تفاعلية اتلغت قبل الإرسال — استيلاء بشري',
                ]);
            } catch (\Throwable $e) {}
            return null;
        }
        $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
        $dest = $conversation->contact_jid;
        if (!preg_match('/^[^@]+@[^@]+$/', (string) $dest)) {
            return null;
        }

        if (!empty($spec['body']) && is_string($spec['body'])) {
            $spec['body'] = self::AI_TAG . self::stripAiTag($spec['body']);
        }

        $bodyText = ($spec['title'] ? $spec['title'] . "\n" : '') . ($spec['body'] ?? '');
        $row = WhatsAppMessage::create([
            'user_id' => $userId,
            'session_id' => $session->id,
            'conversation_id' => $conversation->id,
            'from' => $session->phone_number,
            'to' => $dest,
            'message' => $bodyText,
            'message_type' => 'interactive',
            'payload' => $spec,
            'direction' => 'outgoing',
            'origin' => WhatsAppMessage::ORIGIN_CRM_BOT,
            'status' => WhatsAppMessage::STATUS_PENDING,
            'sent_at' => now(),
            'timestamp' => now(),
        ]);
        $idemKey = 'wa_msg_' . $row->id;
        $row->update(['idempotency_key' => $idemKey]);

        try {
            $res = Http::withHeaders(['Authorization' => 'Bearer ' . config('services.whatsapp.api_key')])
                ->timeout(60)
                ->post("{$engineUrl}/api/whatsapp/send-message", [
                    'sessionId' => $session->nodeUserId(),
                    'to' => $dest,
                    'type' => 'interactive',
                    'content' => $spec,
                    'autoReply' => true,
                    'clientMessageId' => $idemKey,
                ]);

            $data = $res->json();
            if (!$res->successful() || !($data['success'] ?? false)) {
                $err = (string) ($data['message'] ?? ('HTTP ' . $res->status()));
                Log::warning('SellerBot interactive send rejected: ' . $err);
                $row->update(['status' => WhatsAppMessage::STATUS_FAILED, 'error_message' => mb_substr($err, 0, 500)]);
                return null;
            }

            $engineId = $data['messageId'] ?? ('out_' . uniqid());
            $reconciler = app(\App\Services\WhatsAppEngineReconciler::class);
            $row = $reconciler->promoteSentRow($row, $engineId, [
                'conversation_id' => $conversation->id,
                'origin' => WhatsAppMessage::ORIGIN_CRM_BOT,
                'idempotency_key' => $idemKey,
                'payload' => $spec,
                'message_type' => 'interactive',
            ]);

            $conversation->update([
                'last_message' => $bodyText,
                'last_message_type' => 'interactive',
                'last_message_direction' => 'outgoing',
                'last_message_status' => 'sent',
                'last_message_at' => now(),
            ]);

            return $row;
        } catch (\Throwable $e) {
            Log::warning('SellerBot interactive send failed: ' . $e->getMessage());
            $kind = \App\Services\WhatsAppEngineReconciler::classifyThrowable($e);
            $row->update([
                'status' => $kind === 'ambiguous' ? WhatsAppMessage::STATUS_AMBIGUOUS : WhatsAppMessage::STATUS_FAILED,
                'error_message' => mb_substr($e->getMessage(), 0, 500),
            ]);
            return null;
        }
    }

    private function setTyping(WhatsAppSession $session, string $contactJid, bool $composing): void
    {
        try {
            $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
            Http::timeout(8)
                ->withHeaders(['Authorization' => 'Bearer ' . config('services.whatsapp.api_key')])
                ->post("{$engineUrl}/api/whatsapp/send-presence", [
                    'userId' => $session->nodeUserId(),
                    'to' => $contactJid,
                    'state' => $composing ? 'composing' : 'paused',
                ]);
        } catch (\Throwable $e) {
            Log::debug('SellerBot presence failed: ' . $e->getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    private function isConfirmText(string $body): bool
    {
        $b = mb_strtolower(trim($body));
        return in_array($b, ['1', 'تأكيد', 'اكد', 'أكد', 'موافق', 'تمام', 'ok', 'yes', 'اوكي', 'اوك'], true)
            || (bool) preg_match('/^(تأكيد|أكد|اكد)\b/u', $b);
    }

    private function isCancelText(string $body): bool
    {
        $b = mb_strtolower(trim($body));
        return in_array($b, ['2', 'إلغاء', 'الغاء', 'الغي', 'لأ', 'لا', 'no', 'cancel', 'مش عايز', 'مش عاوز'], true)
            || (bool) preg_match('/^(إلغاء|الغاء|الغي|لا مش)\b/u', $b);
    }

    private function normalizeItems(array $items): array
    {
        $out = [];
        foreach ($items as $item) {
            if (!is_array($item)) {
                continue;
            }
            $name = trim((string) ($item['name'] ?? $item['title'] ?? ''));
            if ($name === '') {
                continue;
            }
            $out[] = [
                'product_id' => $item['product_id'] ?? $item['id'] ?? null,
                'name' => $name,
                'qty' => max(1, (int) ($item['qty'] ?? $item['quantity'] ?? 1)),
                'price' => is_numeric($item['price'] ?? null) ? (float) $item['price'] : null,
            ];
        }
        return $out;
    }

    private function sumItems(array $items): ?float
    {
        $sum = 0.0;
        $seen = false;
        foreach ($items as $item) {
            if (isset($item['price']) && is_numeric($item['price'])) {
                $sum += ((float) $item['price']) * max(1, (int) ($item['qty'] ?? 1));
                $seen = true;
            }
        }
        return $seen ? $sum : null;
    }

    private function orderSummaryText(SellerBotOrder $order, SellerBotSetting $settings, array $products = [], ?array $quote = null): string
    {
        $quoteItemsById = collect($quote['items'] ?? [])->keyBy(fn ($qi) => (string) ($qi['product_id'] ?? ''));
        $lines = ["🧾 ملخص الطلب رقم #{$order->id}:"];
        foreach ((array) $order->items as $item) {
            $qty = max(1, (int) ($item['qty'] ?? 1));
            $pid = (string) ($item['product_id'] ?? '');
            $qi = $pid !== '' ? $quoteItemsById->get($pid) : null;
            $lineTotal = is_numeric($qi['line_total'] ?? null)
                ? (float) $qi['line_total']
                : $this->itemLineSubtotal($item, $products);
            $unit = isset($item['price']) ? (float) $item['price'] : null;

            if ($lineTotal !== null && $unit !== null && abs($lineTotal - ($unit * $qty)) > 0.01) {
                $offerLabel = !empty($qi['offer']) ? " ({$qi['offer']})" : ' (سعر العرض)';
                $priceText = $this->money($lineTotal, $order->currency) . $offerLabel;
            } elseif ($lineTotal !== null && $qty > 1) {
                $priceText = $this->money($lineTotal, $order->currency) . ' (' . $this->money($unit, $order->currency) . ' للقطعة)';
            } elseif ($unit !== null) {
                $priceText = $this->money($unit, $order->currency);
            } else {
                $priceText = 'حسب المتجر';
            }
            $lines[] = "• {$item['name']} × {$qty} — {$priceText}";
        }
        if ($order->total !== null) {
            $lines[] = 'الإجمالي شامل الشحن والتحصيل: ' . $this->money($order->total, $order->currency);
        } else {
            $lines[] = 'الإجمالي يتحسب على العنوان ويشمل الشحن والتحصيل';
        }
        if ($order->customer_name) {
            $lines[] = 'الاسم: ' . $order->customer_name;
        }
        if ($order->address) {
            $lines[] = 'العنوان: ' . $order->address;
        }
        if ($order->notes) {
            $lines[] = 'ملاحظات: ' . $order->notes;
        }
        $lines[] = '';
        $lines[] = 'لو الأزرار مش ظاهرة عندك اكتب: 1 للتأكيد — 2 للإلغاء';
        return implode("\n", $lines);
    }

    private function money($amount, ?string $currency): string
    {
        if ($amount === null || $amount === '') {
            return '—';
        }
        $formatted = rtrim(rtrim(number_format((float) $amount, 2), '0'), '.');
        return $formatted . ' ' . ($currency ?: 'جنيه');
    }

    private function log(
        SellerBotSetting $settings,
        ?WhatsAppConversation $conversation,
        ?WhatsAppMessage $incoming,
        string $event,
        ?string $detail = null,
        ?string $model = null,
        ?int $tokensIn = null,
        ?int $tokensOut = null,
    ): void {
        try {
            SellerBotLog::create([
                'user_id' => $settings->user_id,
                'session_id' => $settings->session_id,
                'conversation_id' => $conversation?->id,
                'incoming_message_id' => $incoming?->id,
                'event' => $event,
                'detail' => $detail,
                'ai_model' => $model,
                'tokens_in' => $tokensIn,
                'tokens_out' => $tokensOut,
            ]);
        } catch (\Throwable $e) {
            Log::debug('SellerBot log write failed: ' . $e->getMessage());
        }
    }
}
