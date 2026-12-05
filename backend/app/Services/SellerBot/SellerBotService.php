<?php

namespace App\Services\SellerBot;

use App\Jobs\SendWhatsAppMessageJob;
use App\Models\SellerBotCoachMessage;
use App\Models\SellerBotConversation;
use App\Models\SellerBotKnowledge;
use App\Models\SellerBotLog;
use App\Models\SellerBotOrder;
use App\Models\SellerBotSetting;
use App\Models\User;
use App\Models\WhatsAppConversation;
use App\Models\WhatsAppMessage;
use App\Models\WhatsAppSession;
use App\Services\ExpoPushService;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * «البياع» — Trendat sales bot.
 *
 * Reply pipeline per incoming message:
 *   1. honor the human-handoff window (agent typed → bot stays silent)
 *   2. interactive button taps / text fallbacks resolve pending orders first
 *   3. knowledge base (owner-taught facts) is searched BEFORE the store API
 *   4. store catalog (read-only) is injected for real prices/stock
 *   5. OpenRouter JSON call → reply + collected fields + order_ready flag
 *   6. a ready order sends the WhatsApp interactive confirm/cancel buttons;
 *      cancel re-enters the AI with a negotiation system note
 */
class SellerBotService
{
    public function __construct(private SellerStoreClientFactory $stores)
    {
    }

    // ------------------------------------------------------------------
    // Incoming customer message
    // ------------------------------------------------------------------

    /**
     * Explicit bot stop commands — the ONLY way a chat is silenced.
     * Works from either side: the owner typing «يوقف/stop/سيبه» from the
     * phone or CRM, OR the customer texting «stop/بلاش» — a customer who
     * asks to stop is honored too.
     */
    public static function isBotStopText(string $body): bool
    {
        // Hamza-folded lowercase — «أشتغل/أوقف/إيقاف» must match the plain-ا
        // forms below; Egyptians type both spellings interchangeably.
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
     * Resume commands — bring the bot back before the pause window ends:
     * «اشتغل / resume / كمّل» — clearing the flag is idempotent.
     */
    public static function isBotResumeText(string $body): bool
    {
        // Same hamza folding as isBotStopText — «أشتغل» must hit «اشتغل».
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
     * True when the conversation's contact is one of the account's own
     * WhatsApp numbers — another device on the same CRM account. Replying
     * makes two bots/auto-greetings ping-pong (own numbers carry their own
     * auto-replies), so every bot entry point skips these chats.
     * @lid contacts can't be resolved to a phone — they pass through.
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
        // Exempt numbers (the owner's own test phone) still get replies even
        // though they may also be hosted on this CRM.
        if ($settings && self::isExemptContact($settings, $contactDigits)) {
            return false;
        }
        // Any number hosted on this CRM cluster — hosted lines can belong to
        // different users (the pharmacy line is a different user than the
        // store) and each may run its own auto-replies/greeting bot.
        return WhatsAppSession::whereNotNull('phone_number')
            ->get(['phone_number'])
            ->contains(fn ($s) => str_ends_with($contactDigits, (string) $s->phone_number)
                || str_ends_with((string) $s->phone_number, $contactDigits));
    }

    /**
     * True when the contact's digits match the settings' guard_exempt_phones
     * list — hosted numbers the owner still wants the bot to answer (their
     * own test line). Also used to relax the per-chat reply cap for them.
     */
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

    public function handleIncoming(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        WhatsAppMessage $incoming,
        ?array $button = null,
    ): void {
        $conversation->refresh();

        // Own-device guard — same check lives in ProcessSellerBotMessageJob;
        // repeated here so button taps / future dispatchers can't slip past.
        if (self::isOwnDevice($session, $conversation, $settings)) {
            return;
        }

        // Human handoff — an agent is handling this chat right now.
        if ($conversation->ai_disabled_until && $conversation->ai_disabled_until->isFuture()) {
            $this->log($settings, $conversation, $incoming, 'handoff', 'رد بشري نشط — البوت صامت');
            return;
        }

        // Anti-loop governor — if the far side is itself automated, replies
        // would ping-pong forever and the sustained 1:1 send rate looks like
        // spam to WhatsApp. Sustained-volume cap: forced quiet after 25 bot
        // replies in a single hour on one chat. Exempt contacts (the owner's
        // test line) skip the conv cap — testing burns it in minutes.
        $contactDigits = preg_replace('/\D/', '', (string) $conversation->contact_jid);
        $exemptChat = self::isExemptContact($settings, $contactDigits);
        $recentReplies = SellerBotLog::where('conversation_id', $conversation->id)
            ->where('event', 'ai_reply')
            ->where('created_at', '>=', now()->subHour())
            ->count();
        if (!$exemptChat && $recentReplies >= 25) {
            $this->log($settings, $conversation, $incoming, 'rate_limited', 'سقف 25 رد/ساعة على الشات — هدوء إجباري مضاد للحظر');
            return;
        }
        // Session-wide runaway backstop — only fires if something is
        // fundamentally broken (a bug loop), never on real customer traffic.
        if (SellerBotLog::where('session_id', $settings->session_id)
            ->where('event', 'ai_reply')
            ->where('created_at', '>=', now()->subHour())
            ->count() >= 200) {
            $this->log($settings, $conversation, $incoming, 'rate_limited_session', 'سقف 200 رد/ساعة للحساب — هدوء إجباري');
            return;
        }

        $state = SellerBotConversation::firstOrCreate(
            [
                'session_id' => $session->id,
                'whatsapp_conversation_id' => $conversation->id,
            ],
            ['user_id' => $settings->user_id, 'state' => SellerBotConversation::STATE_IDLE, 'collected' => []]
        );
        $state->update(['last_message_at' => now()]);

        // 1) A button tap always wins over free text.
        $buttonId = trim((string) ($button['id'] ?? ''));
        if ($buttonId !== '') {
            $this->handleButtonTap($settings, $session, $conversation, $state, $incoming, $buttonId);
            return;
        }

        $body = trim((string) ($incoming->message ?? ''));
        if ($body === '') {
            $this->log($settings, $conversation, $incoming, 'skipped', 'رسالة بدون نص (وسائط/غيرها)');
            return;
        }

        // 2) While an order awaits confirmation, a clear confirm/cancel in
        //    text counts too — whether the customer saw buttons or the
        //    numbered fallback. Making them repeat the tap loses sales.
        if ($state->state === SellerBotConversation::STATE_AWAITING_CONFIRMATION) {
            $order = $state->activeOrder;
            if ($order && $order->status === SellerBotOrder::STATUS_PENDING) {
                $negated = (bool) preg_match('/(مش|موش|ما|لأ|محظور)[\s\p{L}]{0,25}(أوردر|اوردر|طلب|أكد|اكد|تأكيد|أكد)/u', $body);
                if ($this->isCancelText($body) || (!$negated && preg_match('/(إلغاء|الغاء|الغي|الغِ|cancel|شيل|امسح)/u', $body))) {
                    $this->startNegotiation($settings, $session, $conversation, $state, $order, $incoming);
                    return;
                }
                // Confirm words may sit mid-sentence ("عايز اكد اوردر الاربع
                // علب") — a leading-word check loops customers back to a
                // second buttons message forever.
                if (!$negated && ($this->isConfirmText($body) || preg_match('/(تأكيد|أكد|اكد|أكدت|اتأكد|متأكد|أكدني|اكده|أكده|confirm|اوكي|موافق|اتفقنا|ماشي|ماشى|أيوه|ايوه|أيوة|ايوة|تمام|خلاص|كمّل|كمل)/u', $body))) {
                    $this->confirmOrder($settings, $session, $conversation, $state, $order);
                    return;
                }
            }
        }

        $this->runSellerTurn($settings, $session, $conversation, $state, $body, $incoming);
    }

    /**
     * One full AI sales turn: knowledge → store → reply → maybe buttons.
     */
    private function runSellerTurn(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        string $body,
        ?WhatsAppMessage $incoming,
        ?string $systemNote = null,
    ): void {
        $context = WhatsAppMessage::where('conversation_id', $conversation->id)
            ->whereNotNull('message')
            ->orderBy('created_at', 'desc')
            ->limit(max(4, (int) ($settings->context_limit ?: 12)))
            ->get(['message', 'direction', 'message_type', 'created_at'])
            ->sortBy('created_at')
            ->values()
            ->all();

        // Owner-taught knowledge first, live store catalog second.
        $knowledge = $this->searchKnowledge($settings->user_id, $body);
        $products = $this->stores->for($settings)->searchProducts($body);
        if (!$products) {
            $products = $this->searchProductsRanked($settings, $body);
        }
        $recent = '';
        if (!$products) {
            // A bare follow-up ("موجود؟", "أيوة", "بكام؟", "اعمل الاوردر")
            // names no product — resolve against the conversation itself:
            // customer messages AND the bot's own replies (they name the
            // agreed item even when the customer says just "عرض الاربع علب").
            $recent = collect($context)
                ->take(-6)
                ->map(fn ($m) => (string) $m->message)
                ->implode(' ');
            if (trim($recent) !== '' && trim($recent) !== trim($body)) {
                $products = $this->searchProductsRanked($settings, $body . ' ' . $recent);
            }
        }

        // Synced catalog — the store's phrase-match `q` misses constantly
        // ("عرض الاربع علب" → 0 hits even though كنوكي exists). The local
        // mirror token-matches anything in the shop, so merge its hits in:
        // products the live search found stay first (freshest stock), the
        // rest fill in what the API dropped.
        $topTied = 0;
        $cached = $this->searchCachedCatalog($settings, $body, 8, $topTied);
        if (!$cached && $recent !== '') {
            $cached = $this->searchCachedCatalog($settings, $body . ' ' . $recent, 8, $topTied);
        }
        // Several catalog products tie on the same vague phrase («جهاز
        // المساج» → مساج الأصابع + جهاز التدليك) — the model must show all
        // top candidates and let the customer confirm one, never guess.
        if ($topTied >= 2) {
            $names = collect($cached)->take(4)->pluck('name')->implode(' / ');
            $systemNote = trim(($systemNote ? $systemNote . ' ' : '')
                . "سؤال العميل عام — في {$topTied} منتجات مطابقة ({$names}). اعرضهم كلهم بأسعارهم وخليه يأكد أنهي واحد يقصده، متختارش مكانه.");
        }
        foreach ($cached as $cp) {
            $cid = (string) ($cp['id'] ?? '');
            if ($cid === '' || collect($products)->contains(fn ($p) => (string) ($p['id'] ?? '') === $cid)) {
                continue;
            }
            $products[] = $cp;
        }
        $products = array_slice(array_values($products), 0, 12);

        // CTWA ad click — the customer's opener ("أريد معلومات عن هذا")
        // names nothing, but the message carries the ad card: landing
        // domain + title resolve the exact product, and it leads the list.
        $ad = is_array($incoming?->payload ?? null) ? ($incoming->payload['ad'] ?? null) : null;
        if (is_array($ad)) {
            $adProduct = $this->resolveAdProduct($settings, $ad);
            if ($adProduct) {
                $aid = (string) ($adProduct['id'] ?? '');
                $products = array_values(array_merge(
                    [$adProduct],
                    collect($products)->reject(fn ($p) => (string) ($p['id'] ?? '') === $aid)->all()
                ));
                $adHint = 'العميل ضغط على إعلان المنتج «' . ($adProduct['name'] ?? '') . '» — هو جاي يسأل عنه بالظبط، افتح بيه على طول متسألوش يعني إيه.';
                $systemNote = trim(($systemNote ? $systemNote . ' ' : '') . $adHint);
                $this->log($settings, $conversation, $incoming, 'ad_click', 'إعلان → ' . ($adProduct['name'] ?? '?'));
            } else {
                $this->log($settings, $conversation, $incoming, 'ad_click_unmatched', 'إعلان بدون منتج متطابق: ' . mb_substr(json_encode($ad, JSON_UNESCAPED_UNICODE), 0, 200));
            }
        }

        // Durable product memory — merge this turn's hits into last_products
        // so bare follow-ups ("أيوة", "موجود؟") keep the discussed items in
        // view instead of asking the customer to repeat the product name.
        if ($products) {
            $merged = $products;
            foreach (($state->last_products ?: []) as $rp) {
                $rid = $rp['id'] ?? null;
                if (!$rid || !collect($merged)->contains(fn ($p) => (string) ($p['id'] ?? '') === (string) $rid)) {
                    $merged[] = $rp;
                }
            }
            $state->update(['last_products' => collect($merged)->take(10)
                ->map(fn ($p) => array_intersect_key($p, array_flip(['id', 'name', 'price', 'old_price', 'stock', 'shipping_fee', 'offers', 'category'])))
                ->values()->all()]);
            $products = $merged;
        } elseif (!empty($state->last_products)) {
            $products = $state->last_products;
        }

        $this->setTyping($session, $conversation->contact_jid, true);

        try {
            $result = $this->generate($settings, $conversation, $state, $body, $knowledge, $products, $context, $systemNote);
        } catch (\Throwable $e) {
            $this->setTyping($session, $conversation->contact_jid, false);
            $this->log($settings, $conversation, $incoming, 'error', 'فشل توليد الرد: ' . $e->getMessage());
            return;
        }

        $this->log(
            $settings,
            $conversation,
            $incoming,
            'ai_reply',
            mb_substr($result['reply'], 0, 500),
            $result['model'] ?? null,
            $result['tokens_in'] ?? null,
            $result['tokens_out'] ?? null,
        );

        // Merge newly collected customer fields (name/address/phone/…).
        $collected = $state->collected ?? [];
        $changed = false;
        foreach (($result['collected'] ?? []) as $k => $v) {
            $v = is_string($v) ? trim($v) : $v;
            if ($v !== null && $v !== '' && ($collected[$k] ?? null) !== $v) {
                $collected[$k] = $v;
                $changed = true;
            }
        }
        if ($changed) {
            $state->update(['collected' => $collected]);
        }

        // Ready order + all required fields → draft + confirmation buttons.
        $missing = array_values(array_diff($settings->requiredFields(), array_keys(array_filter($collected))));
        if (!empty($result['order_ready']) && empty($missing) && !empty($result['items'])) {
            $this->askConfirmation($settings, $session, $conversation, $state, $collected, $result, $products);
            return;
        }

        // The customer gave an explicit verbal confirm but the model never
        // raised order_ready — a sale would silently die while the reply
        // claims it's registered. One forced closing turn to capture it.
        if (empty($result['order_ready']) && empty($missing) && $this->customerConfirmed($body)) {
            try {
                $retry = $this->generate(
                    $settings, $conversation, $state, $body, $knowledge, $products, $context,
                    'العميل أكد الشراء صراحة في آخر رسالة. أرجع order_ready=true فوراً واملأ items من قائمة المتجر بـ product_id الحقيقي والسعر الحقيقي وtotal النهائي شامل الشحن ورسوم COD — ده تسجيل الأوردر نفسه مش مجرد رد.'
                );
            } catch (\Throwable $e) {
                $retry = null;
            }
            if ($retry && !empty($retry['order_ready']) && !empty($retry['items'])) {
                $this->askConfirmation($settings, $session, $conversation, $state, $collected, $retry, $products);
                return;
            }
        }

        $reply = $this->cleanReply((string) ($result['reply'] ?? ''));
        if ($reply !== '') {
            $this->sendText($settings, $session, $conversation, $reply);
        }
    }

    /** Digits from a PN-form JID (`2010…@s.whatsapp.net`), null for @lid. */
    private function jidPhone(?string $jid): ?string
    {
        $jid = (string) $jid;
        if (!str_ends_with($jid, '@s.whatsapp.net')) {
            return null;
        }
        $digits = preg_replace('/\D+/', '', explode('@', $jid)[0]);
        return $digits !== '' ? $digits : null;
    }

    /** Plausible Egyptian mobile: 010/011/012/015 + 8 digits, non-trivial. */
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
        // Reject joke patterns: all-same digits or a digit sequence
        // (01000000000, 01234567890…).
        $tail = substr($d, 3);
        if (preg_match('/^(.)\1{7}$/', $tail)) {
            return false;
        }
        return !str_contains('0123456789098765432109876543210', $tail);
    }

    /** Customer text carries an explicit purchase confirmation. */
    private function customerConfirmed(string $body): bool
    {
        return (bool) preg_match(
            '/(تأكيد|أكد|أكدت|اتأكد|متأكد|موافق|اتفقنا|ماشي|أيوه|ايوه|تمام|تم ب|تم الطلب|يلا بينا|هاته|هاتها|عايزه|عايزها|كمّل|كمل|خلاص)/u',
            $body
        );
    }

    /**
     * Model replies often arrive soft-wrapped (newline mid-sentence, padded
     * markdown) which renders as random gaps inside the WhatsApp bubble.
     * Sales replies are conversational — flatten to one flowing line.
     */
    private function cleanReply(string $text): string
    {
        $text = str_replace(['**', '__', '`', '###', '##'], '', $text);
        // Collapse spaces/tabs but KEEP line breaks — replies read as short
        // WhatsApp-style lines, not one run-on blob.
        $text = preg_replace('/[^\S\n]+/u', ' ', $text);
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
        // Upsell quick-pick — the customer tapped a recommended product after
        // their order confirmed. Resolve it from the catalog mirror, keep it
        // in last_products, and let the seller turn pitch + re-order.
        if (preg_match('/^sbot_pick_(\d+)$/', $buttonId, $pm)) {
            $product = \App\Models\SellerBotProduct::where('seller_bot_setting_id', $settings->id)
                ->where('product_id', (string) $pm[1])
                ->first();
            if (!$product) {
                $this->sendText($settings, $session, $conversation, 'المنتج ده مش متاح حالياً يا فندم — تحب أرشحلك بديل؟');
                return;
            }
            $catalog = $product->toCatalogArray();
            $state->update(['last_products' => collect([$catalog])
                ->merge($state->last_products ?: [])
                ->unique(fn ($p) => (string) ($p['id'] ?? ''))
                ->take(10)->values()->all()]);
            $this->log($settings, $conversation, $incoming, 'upsell_pick', "العميل اختار «{$product->name}» من التوصيات");
            $this->runSellerTurn(
                $settings,
                $session,
                $conversation,
                $state,
                'العميل ضغط على «' . $product->name . '» من رسالة التوصيات اللي اتبعتت بعد تأكيد طلبه.',
                $incoming,
                'العميل مهتم بمنتج من توصيات ما بعد الطلب — اعرضه باختصار (مميزاته وسعره وعرضه لو فيه) وحوّل اهتمامه لطلب جديد: بياناته محفوظة في collected فمتسألهاش تاني، والكمية الافتراضية قطعة واحدة إلا لو قال غير كده.'
            );
            return;
        }

        if (!preg_match('/^sbot_(confirm|cancel)_(\d+)$/', $buttonId, $m)) {
            // A foreign button (campaign/menu) — let the AI handle the tap text.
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

        // cancel
        if ($order->status === SellerBotOrder::STATUS_PENDING) {
            $this->log($settings, $conversation, $incoming, 'order_cancel_tap', "طلب #{$order->id} — العميل ضغط إلغاء، بدء التفاوض");
            $this->startNegotiation($settings, $session, $conversation, $state, $order, $incoming);
        } else {
            $this->sendText($settings, $session, $conversation, 'طلبك اتأكد ودخل التنفيذ بالفعل — لو محتاج تعديل ابعتلي التفاصيل وهظبطهالك.');
        }
    }

    /**
     * The model sometimes invents a product_id (it wrote "1" for kinoki whose
     * real id is 5920 — SuqLive hard-rejects foreign ids). Heal every item
     * against the catalog actually fetched: unknown ids get remapped by name,
     * and prices always come from the store, not the model's memory.
     */
    private function healItems(array $items, array $products, ?SellerStoreClient $client = null, ?SellerBotSetting $settings = null): array
    {
        $byId = collect($products)->keyBy(fn ($p) => (string) ($p['id'] ?? ''));

        foreach ($items as &$it) {
            $id = (string) ($it['product_id'] ?? '');
            $match = $id !== '' ? $byId->get($id) : null;

            if (!$match) {
                $match = $this->matchProductByName($it, $products);
            }

            // The synced catalog knows every product in the shop — a token
            // match there resolves items the live `q` search keeps missing.
            if (!$match && $settings) {
                $match = $this->matchProductByName(
                    $it,
                    $this->searchCachedCatalog($settings, (string) ($it['name'] ?? ''), 5)
                );
            }

            // Last resort: the item name may be agreed in chat but absent
            // from this turn's catalog — ask the store directly. The API
            // phrase-matches `q`, so a name prefixed with offer jargon
            // ("عرض 4 علب لاصقات…") returns nothing — keyword-search too.
            if (!$match && $client) {
                $candidates = $client->searchProducts((string) ($it['name'] ?? ''), 4);
                if (!$candidates) {
                    foreach ($this->keywords((string) ($it['name'] ?? '')) as $kw) {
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

            if ($match) {
                $it['product_id'] = $match['id'] ?? $it['product_id'];
                if (($match['price'] ?? null) !== null && $match['price'] !== '') {
                    $it['price'] = $match['price'];
                }
            } else {
                // Couldn't verify the id — drop it so the store doesn't reject
                // a foreign key; a name match may still resolve server-side.
                $it['product_id'] = null;
            }

            // Offer wording ("عرض 4 علب …") often arrives as qty=1 — the
            // bundle count lives in the name, the store prices per unit.
            if (preg_match('/(\d+)\s*(علب|علبة|قطع|قطعة|حبة|كيس|زوج|سط)/u', (string) ($it['name'] ?? ''), $qm)
                && (int) $qm[1] > (int) ($it['qty'] ?? 1)) {
                $it['qty'] = (int) $qm[1];
            }
        }

        return $items;
    }

    /** Best catalog product for an item by name-token overlap, or null. */
    private function matchProductByName(array $item, array $products): ?array
    {
        $tokens = array_values(array_filter(array_map(
            fn ($t) => $this->stemToken($t),
            preg_split('/[^\p{L}\p{N}]+/u', \App\Models\SellerBotProduct::normalizeName((string) ($item['name'] ?? ''))) ?: []
        ), fn ($t) => mb_strlen($t) >= 3));
        if (!$tokens || !$products) {
            return null;
        }

        $best = null;
        $bestScore = 0;
        foreach ($products as $p) {
            $pn = \App\Models\SellerBotProduct::normalizeName((string) ($p['name'] ?? ''));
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
     * Governorate → shipping fee, same tiers as the store's own engine.
     * Normalizes hamza/taa-marbuta/ya so «الإسماعيلية» and «اسماعيليه» both hit.
     */
    private const GOVERNORATE_FEES = [
        39 => ['قاهرة','قاهره','جيزة','جيزه','جيزة','اسكندرية','اسكندريه','إسكندرية','بحيرة','بحيره','كفر الشيخ','كفر شيخ','غربية','غربيه','منوفية','منوفيه','شرقية','شرقيه','دقهلية','دقهليه','دمياط','بورسعيد','بور سعيد','اسماعيلية','اسماعيليه','إسماعيلية','سويس','بني سويف','بنى سويف','فيوم','فايوم','منيا','منية'],
        47 => ['اسيوط','أسيوط','سوهاج','قنا','اقصر','أقصر','اسوان','أسوان'],
        70 => ['مطروح','سيناء','سينا','بحر احمر','بحر أحمر','وادى جديد','وادي جديد','واحة','واحه'],
    ];

    private function governorateFee(?string $address): ?int
    {
        if (!$address) {
            return null;
        }
        $a = mb_strtolower($address);
        $a = str_replace(['أ','إ','آ'], 'ا', $a);
        $a = str_replace(['ة'], 'ه', $a);
        $a = str_replace(['ى'], 'ي', $a);
        foreach (self::GOVERNORATE_FEES as $fee => $names) {
            foreach ($names as $n) {
                $nn = str_replace(['أ','إ','آ'], 'ا', mb_strtolower($n));
                $nn = str_replace(['ة'], 'ه', $nn);
                $nn = str_replace(['ى'], 'ي', $nn);
                if (preg_match('/' . preg_quote($nn, '/') . '/u', $a)) {
                    return (int) $fee;
                }
            }
        }
        return null;
    }

    /**
     * Authoritative-ish total: bundle/item prices + governorate shipping +
     * per-product shipping fees (when the catalog exposes them) + COD fee.
     * When SuqLive adds a /quote endpoint this becomes exact automatically —
     * store-side pricing already applies the same rules.
     */
    private function computeOrderTotal(array $items, ?string $address, array $products): ?float
    {
        $sum = $this->sumItems($items);
        if ($sum === null) {
            return null;
        }
        $gov = $this->governorateFee($address);
        // Extra shipping is charged ONCE per order line, never per unit —
        // same rule as the store's own placeOrder.
        $productFees = collect($items)->sum(function ($it) use ($products) {
            $p = collect($products)->first(fn ($x) => (string) ($x['id'] ?? '') === (string) ($it['product_id'] ?? ''));
            $fee = $p['shipping_fee'] ?? null;
            return is_numeric($fee) ? (float) $fee : 0;
        });
        return $sum + ($gov ?? 0) + $productFees + 9;
    }

    /**
     * Exact store-side pricing — the same engine that prices real orders.
     * Null when no quote path is wired or the call fails (local estimate
     * takes over). Error payloads (insufficient_stock etc.) still count as
     * a usable answer: callers can decide how to surface them.
     */
    private function quoteOrder(
        SellerBotSetting $settings,
        \App\Services\SellerBot\SellerStoreClient $client,
        array $items,
        ?string $address,
    ): ?array {
        if (trim((string) ($settings->store_quote_path ?? '')) === '' || !$client->isConfigured()) {
            return null;
        }
        try {
            $resp = $client->getQuote(
                $settings->store_slug ?: 'trendat',
                array_values(array_map(fn ($it) => [
                    'product_id' => $it['product_id'] ?? null,
                    'qty' => max(1, (int) ($it['qty'] ?? 1)),
                ], $items)),
                $address
            );
            return is_array($resp) ? $resp : null;
        } catch (\Throwable $e) {
            return ['success' => false, 'error' => $e->getMessage()];
        }
    }

    /** Create/refresh the pending order and send the interactive buttons. */
    private function askConfirmation(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        array $collected,
        array $result,
        array $products = [],
    ): void {
        // Gate: a collected phone that isn't a plausible Egyptian mobile
        // (01000000000-style jokes) must not ride the order into the store.
        // Required field → re-ask; optional → drop it so the order falls
        // back to the customer's own WhatsApp number.
        if (!empty($collected['phone']) && !$this->validPhone((string) $collected['phone'])) {
            unset($collected['phone']);
            $state->update(['collected' => $collected]);
            $this->log($settings, $conversation, null, 'phone_invalid', 'رقم غير صالح في collected — اتشال');
            if (in_array('phone', $settings->requiredFields(), true)) {
                $this->sendText($settings, $session, $conversation, 'يا فندم الرقم اللي وصلني مش مظبوط — ممكن تبعتلي رقم موبايلك الصح 11 رقم يبدأ بـ 010/011/012/015 عشان المندوب يقدر يوصلك؟');
                return;
            }
        }

        // Resolve a real Egyptian mobile for the order: collected → digits
        // embedded in a PN-form JID → contact_phone. Privacy-migrated
        // accounts put the LID (e.g. 2746…) in contact_phone — it fails the
        // store's phone check, so never ship it.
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

        // Exact store-side pricing first (same engine as /orders), local
        // estimate as fallback — never the model's bare bundle figure.
        $quote = $this->quoteOrder($settings, $client, $items, $collected['address'] ?? null);
        if ($quote && !empty($quote['success']) && is_numeric($quote['total'] ?? null)) {
            // Undetected governorate means the total rode on a default fee —
            // quoting it would risk under/over-charging again, so ask first.
            if (($quote['governorate_detected'] ?? true) === false) {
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
            $total = $this->computeOrderTotal($items, $collected['address'] ?? null, $products)
                ?? $result['total']
                ?? $this->sumItems($items);
        }

        $order->fill([
            'customer_phone' => $orderPhone,
            'customer_name' => $collected['name'] ?? null,
            'address' => $collected['address'] ?? null,
            'notes' => $collected['notes'] ?? null,
            'items' => $items,
            'total' => $total,
            'currency' => $settings->currency ?: 'جنيه',
            'status' => SellerBotOrder::STATUS_PENDING,
            'cancel_reason' => null,
        ])->save();

        $state->update([
            'state' => SellerBotConversation::STATE_AWAITING_CONFIRMATION,
            'active_order_id' => $order->id,
        ]);

        $summary = $this->orderSummaryText($order, $settings);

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
            // Device/account can't render buttons — fall back to a plain
            // numbered prompt; isConfirmText/isCancelText parse the answer.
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

        // Push the order into SuqLive when an order endpoint is wired — the
        // store write is OPTIONAL; read-only catalog access stays untouched.
        $client = $this->stores->for($settings);
        if (trim((string) $settings->store_order_path) !== '' && $client->isConfigured()) {
            // Heal item ids against the live catalog right before push —
            // orders drafted before the ask-time healing can still carry a
            // model-invented product_id that the store hard-rejects.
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
            try {
                $resp = $client->submitOrder(new SellerBotOrderPayload(
                    store: $settings->store_slug ?: 'trendat',
                    customer: [
                        'name' => $order->customer_name,
                        'phone' => $order->customer_phone,
                        'address' => $order->address,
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

        // Back to idle so the customer can keep shopping; collected contact
        // details stay for the next order.
        $state->update([
            'state' => SellerBotConversation::STATE_IDLE,
            'active_order_id' => null,
            'text_fallback' => false,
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
        // The store's computed total (shipping + COD included) is what the
        // customer actually pays — show it when the push returned one.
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
                ['conversation_id' => $conversation->id, 'chat_jid' => $conversation->contact_jid]
            );
        } catch (\Throwable $e) {
            Log::debug('SellerBot owner push failed: ' . $e->getMessage());
        }

        // Cross-sell: a few seconds after the confirmation so it lands as a
        // separate, natural follow-up. The job itself re-checks every gate
        // (submit_failed, human takeover, bot disabled, already sent).
        \App\Jobs\ProcessSellerBotUpsellJob::dispatch($order->id)->delay(now()->addSeconds(6));
    }

    /**
     * Post-confirmation pitch: up to 3 catalog picks (same category first,
     * then anything carrying an offer) rendered as quick-pick buttons. Each
     * tap returns sbot_pick_<product_id> → handleButtonTap runs a seller turn
     * on that product; a plain-text answer works too because the picks are
     * seeded into last_products.
     */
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

        // Keep the picks in short-term memory — a bare "الأول" or a partial
        // product name in the next message still resolves against them.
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

    /**
     * Rank catalog rows for the upsell: exclude what was ordered, require
     * stock (or unknown), then same-category picks first, offer-carrying
     * products next — those are the easiest extra yes.
     */
    private function pickUpsellProducts(SellerBotSetting $settings, SellerBotOrder $order, int $limit = 3): array
    {
        $bought = collect($order->items ?? [])
            ->pluck('product_id')->map(fn ($v) => (string) $v)->filter()->all();

        $rows = \App\Models\SellerBotProduct::where('seller_bot_setting_id', $settings->id)
            ->where(fn ($q) => $q->whereNull('stock')->orWhere('stock', '>', 0))
            ->get();
        if ($bought) {
            $rows = $rows->reject(fn ($r) => in_array((string) $r->product_id, $bought, true))->values();
        }
        if ($rows->isEmpty()) {
            return [];
        }

        $cats = \App\Models\SellerBotProduct::where('seller_bot_setting_id', $settings->id)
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

    /** Cancellation → the bot goes into negotiation mode. */
    private function startNegotiation(
        SellerBotSetting $settings,
        WhatsAppSession $session,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        SellerBotOrder $order,
        ?WhatsAppMessage $incoming,
    ): void {
        $order->update(['status' => SellerBotOrder::STATUS_PENDING]);
        $state->update(['state' => SellerBotConversation::STATE_NEGOTIATING]);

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
            ->limit(20)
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

        $raw = null;
        $aiError = null;
        try {
            $result = $this->callAI(null, $messages, 2000);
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
                ? 'وصلتني بس مش قادر أشتغل عليها — الـ AI مش بيرد دلوقتي. محتاج مفتاح API شغال (OPENROUTER_API_KEY أو GEMINI_API_KEY). الخطأ: ' . mb_substr($aiError, 0, 120)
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
    // Knowledge + product retrieval
    // ------------------------------------------------------------------

    /** Owner-taught entries matching the customer's text (title/content LIKE). */
    private function searchKnowledge(int $userId, string $text): array
    {
        $words = $this->keywords($text);
        if (!$words) {
            return [];
        }

        return SellerBotKnowledge::where('user_id', $userId)
            ->where('is_enabled', true)
            ->where(function ($q) use ($words) {
                foreach ($words as $w) {
                    $q->orWhere('title', 'like', "%{$w}%")
                      ->orWhere('content', 'like', "%{$w}%");
                }
            })
            ->orderByDesc('updated_at')
            ->limit(8)
            ->get(['kind', 'title', 'content'])
            ->all();
    }

    /** Content words ≥3 chars, deduped, capped — Arabic-safe. */
    private function keywords(string $text): array
    {
        $text = preg_replace('/[\x{064B}-\x{065F}\x{0670}]/u', '', $text); // strip tashkeel
        $parts = preg_split('/[^\p{L}\p{N}]+/u', $text) ?: [];
        $words = array_values(array_unique(array_filter(
            $parts,
            fn ($w) => mb_strlen($w) >= 3 && !in_array($w, ['اللي', 'فيه', 'عندك', 'عندكم', 'عايز', 'عاوز', 'عايزة', 'عاوزة', 'اشتري', 'اشترى', 'شراء', 'محتاج', 'محتاجة', 'ايه', 'ازاي', 'بكام', 'كام', 'لو', 'من', 'على', 'عن', 'مع', 'ده', 'دي', 'انا', 'انت', 'فين', 'هل', 'طيب', 'very'], true)
        )));
        // Query-side stemming — «المساج» must hit «مساج». Product names keep
        // their ال (substring matching bridges it); only the keyword sheds it.
        $words = array_values(array_unique(array_map(
            fn ($w) => $this->stemToken(\App\Models\SellerBotProduct::normalizeName($w)),
            $words
        )));
        return array_slice($words, 0, 6);
    }

    /**
     * Strip the Arabic definite article when the stem stays meaningful:
     * «المساج»→«مساج», «الهوائيه»→«هوائيه». Short stems («الي»→«ي»)
     * stay untouched — a 1-char token would match everything.
     */
    private function stemToken(string $w): string
    {
        // «والمساج» → «مساج» — و + ال conjunction prefix counts too.
        if (mb_strlen($w) >= 6 && mb_substr($w, 0, 3) === 'وال') {
            return mb_substr($w, 3);
        }
        if (mb_strlen($w) >= 5 && mb_substr($w, 0, 2) === 'ال') {
            $stem = mb_substr($w, 2);
            return mb_strlen($stem) >= 3 ? $stem : $w;
        }
        return $w;
    }

    /**
     * UTF-8 levenshtein on ≤2 distance — catches one-edit misspellings
     * like «ماساج»↔«مساج» that substring matching can't bridge.
     */
    private function levUtf(string $a, string $b): int
    {
        $ca = preg_split('//u', $a, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $cb = preg_split('//u', $b, -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $na = count($ca); $nb = count($cb);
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
     * The store's `q` is one exact-ish phrase — a full customer sentence
     * ("عايز اشتري مسدس") never matches a product name. When the whole-body
     * search comes back empty, query each content word on its own and merge:
     * products matching MORE distinct keywords rank first.
     */
    private function searchProductsRanked(SellerBotSetting $settings, string $text, int $limit = 8): array
    {
        $words = $this->keywords($text);
        if (!$words) {
            return [];
        }

        $client = $this->stores->for($settings);
        $found = [];
        foreach ($words as $w) {
            foreach ($client->searchProducts($w, $limit) as $p) {
                $key = $p['id'] ?? $p['name'] ?? uniqid();
                if (!isset($found[$key])) {
                    $found[$key] = ['product' => $p, 'hits' => 0];
                }
                $found[$key]['hits']++;
            }
        }

        uasort($found, fn ($a, $b) => $b['hits'] <=> $a['hits']);
        return array_values(array_map(fn ($f) => $f['product'], array_slice($found, 0, $limit)));
    }

    /**
     * Token-match the locally synced catalog (seller_bot_products). Runs in
     * PHP over ~30 rows — far more forgiving than the store's phrase-match:
     * "عرض 4 علب كنوكي" still lands on the kinoki product. Arabic spellings
     * are normalized on both sides so أ/إ/ة/ى drift never misses.
     */
    private function searchCachedCatalog(SellerBotSetting $settings, string $text, int $limit = 8, ?int &$topTied = null): array
    {
        $topTied = 0;
        $words = array_values(array_filter(array_map(
            fn ($w) => \App\Models\SellerBotProduct::normalizeName($w),
            $this->keywords($text)
        ), fn ($w) => mb_strlen($w) >= 3));
        if (!$words) {
            return [];
        }

        $scored = [];
        foreach (\App\Models\SellerBotProduct::where('seller_bot_setting_id', $settings->id)->get() as $row) {
            $hay = (string) $row->name_search;
            if ($hay === '') {
                continue;
            }
            $hayTokens = preg_split('/[^\p{L}\p{N}]+/u', $hay) ?: [];
            $score = 0;
            foreach ($words as $w) {
                if (str_contains($hay, $w)) {
                    $score++;
                    continue;
                }
                // Fuzzy: a ≥4-char stem one edit away from a name token still
                // counts («ماساج»→«مساج», «كنوكى»→«كنوكي») — half weight.
                if (mb_strlen($w) >= 4) {
                    foreach ($hayTokens as $t) {
                        foreach ([$t, $this->stemToken($t)] as $tt) {
                            if (mb_strlen($tt) >= 3 && $this->levUtf($tt, $w) <= 1) {
                                $score += 0.5;
                                break 2;
                            }
                        }
                    }
                }
            }
            if ($score > 0) {
                $scored[] = ['row' => $row, 'score' => $score];
            }
        }

        usort($scored, fn ($a, $b) => $b['score'] <=> $a['score']);
        if ($scored) {
            $topTied = count(array_filter($scored, fn ($s) => $s['score'] === $scored[0]['score']));
        }
        return array_values(array_map(
            fn ($s) => $s['row']->toCatalogArray(),
            array_slice($scored, 0, $limit)
        ));
    }

    /**
     * Resolve the product a clicked Meta ad points at. Three tries, most
     * precise first: the landing domain matches a product's landing_url
     * host-for-host (msds-ghsyl-laslky.suqlive.com), then slug-token
     * overlap against product URLs, then ad title/body keyword search.
     */
    private function resolveAdProduct(SellerBotSetting $settings, array $ad): ?array
    {
        $rows = \App\Models\SellerBotProduct::where('seller_bot_setting_id', $settings->id)->get();
        if ($rows->isEmpty()) {
            return null;
        }

        $urls = array_filter([$ad['sourceUrl'] ?? null, $ad['title'] ?? null]);
        foreach ($urls as $u) {
            $u = (string) $u;
            $host = parse_url(str_contains($u, '://') ? $u : 'https://' . $u, PHP_URL_HOST);
            if ($host) {
                $exact = $rows->first(fn ($r) => $r->landing_url
                    && parse_url($r->landing_url, PHP_URL_HOST) === $host);
                if ($exact) {
                    return $exact->toCatalogArray();
                }
            }

            // Slug tokens from the ad URL (host label OR path) vs each
            // product's url slug — "msds-ghsyl-laslky" ⊂ "6282-msds-ghsyl-laslky".
            preg_match_all('/[a-z]{3,}/i', $u, $am);
            $adTokens = array_unique($am[0] ?? []);
            if (count($adTokens) >= 2) {
                $best = null;
                $bestScore = 1;
                foreach ($rows as $r) {
                    $slug = (string) ($r->url ?? '') . ' ' . (string) ($r->landing_url ?? '');
                    $score = 0;
                    foreach ($adTokens as $t) {
                        if (str_contains($slug, $t)) {
                            $score++;
                        }
                    }
                    if ($score > $bestScore) {
                        $bestScore = $score;
                        $best = $r;
                    }
                }
                if ($best) {
                    return $best->toCatalogArray();
                }
            }
        }

        $text = trim((string) ($ad['title'] ?? '') . ' ' . (string) ($ad['body'] ?? ''));
        if ($text !== '') {
            $hits = $this->searchCachedCatalog($settings, $text, 1);
            return $hits[0] ?? null;
        }
        return null;
    }

    // ------------------------------------------------------------------
    // AI calls
    // ------------------------------------------------------------------

    private function generate(
        SellerBotSetting $settings,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        string $body,
        array $knowledge,
        array $products,
        array $context,
        ?string $systemNote,
    ): array {
        $messages = [[
            'role' => 'system',
            'content' => $this->buildSalesPrompt($settings, $conversation, $state, $knowledge, $products, $systemNote),
        ]];

        foreach ($context as $msg) {
            if (trim((string) $msg->message) === '') {
                continue;
            }
            $text = $msg->message;
            if ($msg->direction === 'outgoing' && $msg->message_type === 'interactive') {
                $text = "[رسالة تأكيد بأزرار]\n{$text}";
            }
            $messages[] = [
                'role' => $msg->direction === 'incoming' ? 'user' : 'assistant',
                'content' => $text,
            ];
        }

        // Gemini hard-rejects a conversation ending on an assistant turn
        // ("assistant prefill") — always close on the customer's words.
        if (($messages[array_key_last($messages)]['role'] ?? 'user') === 'assistant') {
            $messages[] = ['role' => 'user', 'content' => $body !== '' ? $body : 'تمام'];
        }

        $result = $this->callAI($settings, $messages, 3000);
        $parsed = $this->parseJson($result['reply']) ?? $this->salvageParsed($result['reply']);

        if ($parsed === null) {
            $raw = trim($result['reply']);
            // Model ignored the JSON contract entirely — its text is still a
            // usable reply, but never leak a JSON-looking blob to the customer.
            $parsed = str_starts_with($raw, '{')
                ? ['reply' => 'تمام يا فندم، ممكن تعيدلي طلبك بصيغة تانية؟']
                : ['reply' => $raw];
        }

        return [
            'reply' => trim((string) ($parsed['reply'] ?? '')),
            'collected' => is_array($parsed['collected'] ?? null) ? $parsed['collected'] : [],
            'items' => is_array($parsed['items'] ?? null) ? $this->normalizeItems($parsed['items']) : [],
            'order_ready' => !empty($parsed['order_ready']),
            'total' => isset($parsed['total']) && is_numeric($parsed['total']) ? (float) $parsed['total'] : null,
            'model' => $result['model'],
            'tokens_in' => $result['tokens_in'],
            'tokens_out' => $result['tokens_out'],
        ];
    }

    private function buildSalesPrompt(
        SellerBotSetting $settings,
        WhatsAppConversation $conversation,
        SellerBotConversation $state,
        array $knowledge,
        array $products,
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

        $productsText = $products
            ? collect($products)->map(function ($p) {
                $line = "- {$p['name']}" . (!empty($p['id']) ? " (كود {$p['id']})" : '') . " — السعر: " . ($p['price'] ?? 'غير معلن');
                if (!empty($p['old_price']) && $p['old_price'] != $p['price']) {
                    $line .= " (بدل {$p['old_price']})";
                }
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
                        return $qty . ' بـ' . $price . (!empty($o['free_shipping']) ? ' (شحن مجاني)' : '');
                    })->implode('، ');
                }
                if (!empty($p['description'])) {
                    $line .= "\n  تفاصيل: {$p['description']}";
                }
                if (!empty($p['url'])) {
                    $line .= "\n  لينك: {$p['url']}";
                }
                return $line;
            })->implode("\n")
            : 'لم يتم العثور على منتجات مطابقة في المتجر لهذا السؤال';

        $stateNote = match ($state->state) {
            SellerBotConversation::STATE_NEGOTIATING => 'الحالة الحالية: العميل ألغى الطلب وأنت في وضع التفاوض — افهم السبب وحاول إنقاذ البيع.',
            SellerBotConversation::STATE_AWAITING_CONFIRMATION => 'الحالة الحالية: في انتظار ضغط العميل على أزرار تأكيد/إلغاء الطلب. أي رسالة منه الآن غالباً تعديل أو استفسار — لو عدّل بياناته حدّث collected، ولو أكد رغبته كتابياً أرجع order_ready=true.',
            default => 'الحالة الحالية: محادثة بيع عادية.',
        };

        $orderNote = '';
        $activeOrder = $state->activeOrder;
        if ($activeOrder) {
            $itemsText = collect($activeOrder->items ?? [])->map(fn ($i) => ($i['qty'] ?? 1) . '× ' . ($i['name'] ?? '?'))->implode('، ');
            $orderNote = "الطلب الجاري ({$activeOrder->status}): {$itemsText} — الإجمالي {$activeOrder->total} {$activeOrder->currency}. دي محتويات الطلب الفعلية — رجّع منها لما العميل يسأل عن طلبه.";
        }

        $parts = [
            $persona !== '' ? $persona : implode("\n", [
                'أنت "البياع" — موظف مبيعات شاطر جداً لمتجر تريندات على واتساب. هدفك الأول والأخير تحويل كل محادثة لعملية شراء حقيقية.',
                'شخصيتك: مصري، ودود، محترف، مقنع من غير إلحاح مزعج. بتتكلم العامية المصرية بشكل طبيعي زي بياع حقيقي. شكل ردك مهم للقراءة: قسّمه لجمل قصيرة ونزّل سطر بين كل فكرة والتانية زي رسايل الواتساب الطبيعية — ممنوع كتلة نص واحدة متصلة، وممنوع رموز markdown زي ** أو ### أو نقاط بولت بعلامة -.',
            ]),
            'مصادر معلوماتك بالترتيب: 1) "معلومات البياع" المدخلة من المدير — ملزمة ولها الأولوية القصوى. 2) "منتجات المتجر" — بيانات حية من قاعدة بيانات المتجر، والأسعار والمخزون تُؤخذ منها فقط. ممنوع تماماً تخترع منتجاً أو سعراً غير موجود في البيانات.',
            'أسلوب البيع المطلوب: لو العميل سأل على منتج أبرز مميزاته وفايدته العملية واربطها باحتياجه. لو اتردد أو اعترض على السعر عالج الاعتراض بذكاء (قيمة مقابل سعر/جودة/مميزات) وحافظ على البيع. شجّع على إتمام الشراء بشكل طبيعي وسط الكلام، واجمع بيانات الطلب تدريجياً.',
            "البيانات المطلوبة لتسجيل الطلب: {$required}. أول ما العميل يبان ناوي يشتري والبيانات المطلوبة تكون كاملة أرجع order_ready=true واملأ items و total بالأرقام الحقيقية من المتجر — النظام هيبعتله رسالة تأكيد بأزرار.",
            'حاسم: تسجيل الطلب لا يتم إلا بـ order_ready=true — قولك للعميل «طلبك اتسجل» أو «جاري تجهيزه» بدون الفلاج ده معناه إن الطلب لم يتسجل إطلاقاً، النظام لا يعتبر كلامك النصي أوردر. ممنوع تماماً تقول اتسجل/اتأكد/جاري تجهيزه إلا وorder_ready=true في نفس الرد مع items كاملة.',
            'قاعدة التوفر: المنتج اللي ظاهر في قائمة "منتجات المتجر" بمخزون أكبر من صفر فهو متوفر فوراً — ممنوع تقول خلصان أو مش متوفر وهو ظاهر. ولو المنتج مش في القائمة إطلاقاً ممنوع تدّعي إنه خلصان أو إنك راجعت السيستم أو المخزن — إنت مش بتنفّذ أي مراجعة، القائمة اللي قدامك هي كل المعلومة. اسأل العميل يأكد اسم المنتج أو بعته بصيغة تانية ببساطة.',
            'ممنوع الوعود بأفعال لاحقة: لا تقول هراجع حالاً/هبلغك/هرجعلك/هشيك وارجع لك — إنت مش بتنفّذ أي حاجة بعد الرد ده، رسالتك دي هي كل اللي العميل هيستلمه. عايز تأكد معلومة؟ اللي قدامك في البيانات هو التأكيد.',
            'ذاكرتك حديد: ممنوع تسأل العميل «فكرني/ذكّرني/قولي تاني» عن حاجة اتقالت في المحادثة — المنتجات اللي اتكلمنا عنها في قائمة "منتجات المتجر" قدامك دايماً، وبياناته في collected، وطلبه في "الطلب الجاري". افترض إنك فاكر كل حاجة ورد منها.',
            'لو العميل أكد طلب منتج اتفقتوا عليه في المحادثة ومش لاقيه في قائمة "منتجات المتجر" دلوقتي — ممنوع تقول مش موجود. املأ items بالاسم اللي اتفق عليه بالظبط (زي ما في الكلام) والسعر المعروف، product_id لو فاكره من القائمة، وأرجع order_ready — النظام بيطابق الاسم على المتجر من وراك.',
            'التسعير للعميل: أي إجمالي تقوله لازم يشمل سعر المنتجات + شحن المحافظة + رسوم تحصيل الدفع عند الاستلام 9 جنيه. ممنوع تقول «الإجمالي X» وأنت قاصد سعر المنتج لوحده — العميل بيدفع الإجمالي الشامل عند الاستلام ولو فُوجئ بفرق ممكن يرفض الطلب.',
            'لينكات المنتجات: كل منتج في القائمة ليه حقل «لينك» — تقدر تبعته للعميل لما يسأل عن صور/تفاصيل المنتج أو يطلب لينك صراحة، زي «ده لينك المنتج لو حابب تشوفه». ممنوع تخترع لينك مش موجود، وممنوع تزحم الرد بالينكات — لينك واحد للمنتج المطلوب بس.',
            $stateNote,
            $orderNote,
            "بيانات العميل المجمّعة حتى الآن:\n{$collectedText}",
            "معلومات البياع (تعليمات المدير — أولوية قصوى):\n{$knowledgeText}",
            "منتجات المتجر المرتبطة بالمحادثة (سؤاله الحالي + اللي اتكلمنا عنه قبل كده — ذاكرتك):\n{$productsText}",
            $systemNote ? "ملاحظة عاجلة للرد الحالي: {$systemNote}" : '',
            'أرجع JSON فقط بدون أي نص إضافي بالشكل: {"reply": "نص ردك للعميل", "collected": {"name": "", "phone": "", "address": "", "notes": ""}, "items": [{"product_id": 0, "name": "", "qty": 1, "price": 0}], "order_ready": false, "total": 0} — collected تملأ فيه القيم الجديدة أو المعدّلة فقط. في items لازم تحط product_id = كود المنتج من قائمة المتجر بالظبط مش تخترع كود، والسعر = السعر الحقيقي من المتجر.',
        ];

        return implode("\n\n", array_filter($parts));
    }

    /**
     * Provider dispatch — same convention as AIReplyService: a model slug
     * starting with "gemini-" goes to the direct Gemini API (GEMINI_API_KEY),
     * anything else goes to OpenRouter. When the chosen provider fails and the
     * other one is configured, it gets a shot too — a silent bot loses sales.
     */
    private function callAI(?SellerBotSetting $settings, array $messages, int $maxTokens): array
    {
        $geminiKey = (string) config('services.gemini.api_key');
        $orKey = (string) config('services.openrouter.api_key');

        $model = $settings?->ai_model
            ?: ($geminiKey !== ''
                ? (string) config('services.gemini.default_model', 'gemini-2.5-flash')
                : (string) config('services.openrouter.default_model', 'google/gemini-2.5-flash'));

        $preferGemini = str_starts_with($model, 'gemini-');
        // Cross-provider fallback must not leak the foreign slug — a
        // "google/…" name 404s on the Gemini API and vice-versa.
        $geminiModel = $preferGemini
            ? $model
            : (string) config('services.gemini.default_model', 'gemini-2.5-flash');
        $orModel = $preferGemini
            ? (string) config('services.openrouter.default_model', 'google/gemini-2.5-flash')
            : $model;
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
                try {
                    return $this->viaOpenRouter($orModel, $messages, $maxTokens);
                } catch (\Throwable $e) {
                    $errors[] = $e->getMessage();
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
        $timeout = (int) config('services.openrouter.timeout', 60);
        $maxRetries = (int) config('services.openrouter.max_retries', 2);

        $lastException = null;
        for ($attempt = 0; $attempt <= $maxRetries; $attempt++) {
            try {
                $response = Http::timeout($timeout)
                    ->withHeaders([
                        'Authorization' => 'Bearer ' . $apiKey,
                        'HTTP-Referer' => config('app.url', 'https://crm.wavixa.net'),
                        'X-Title' => 'Wavixa Seller Bot',
                    ])
                    ->post("{$baseUrl}/chat/completions", [
                        'model' => $model,
                        'messages' => $messages,
                        'temperature' => 0.55,
                        'max_tokens' => $maxTokens,
                        'response_format' => ['type' => 'json_object'],
                    ]);

                if (!$response->successful()) {
                    $body = $response->json() ?: [];
                    $error = $body['error']['message'] ?? $response->body() ?: 'OpenRouter request failed';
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
                Log::warning("SellerBot OpenRouter attempt {$attempt} failed: " . $e->getMessage());
                if ($attempt < $maxRetries) {
                    usleep(($attempt + 1) * 500000);
                }
            }
        }

        throw $lastException ?: new \RuntimeException('OpenRouter failed after retries');
    }

    /**
     * Direct Gemini call (free AI-Studio tier works) — the OpenRouter key can
     * die or hit quota while this path keeps the bot alive. Mirrors
     * AIReplyService::generateWithGemini, adapted to chat-format messages.
     */
    private function viaGemini(string $model, array $messages, int $maxTokens): array
    {
        $apiKey = (string) config('services.gemini.api_key');
        if ($apiKey === '') {
            throw new \RuntimeException('Gemini API key is not configured');
        }

        $baseUrl = rtrim(config('services.gemini.base_url', 'https://generativelanguage.googleapis.com/v1beta'), '/');
        $timeout = (int) config('services.gemini.timeout', 60);
        $maxRetries = (int) config('services.gemini.max_retries', 2);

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
                'temperature' => 0.55,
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
                    usleep(($attempt + 1) * 500000);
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
        // Pull the first balanced {...} block out of mixed prose.
        if (preg_match('/\{[\s\S]*\}/u', $raw, $m)) {
            $decoded = json_decode($m[0], true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }
        return null;
    }

    /**
     * Rescue a truncated JSON reply — reasoning models burn tokens before
     * answering, so the JSON can arrive cut mid-string. Whatever fields did
     * survive still carry the sale; a lost "order_ready" would silently
     * drop a ready order.
     */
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

        foreach (['name', 'phone', 'address', 'notes'] as $f) {
            $v = $pick($f);
            if ($v !== null && trim($v) !== '') {
                $parsed['collected'][$f] = trim($v);
            }
        }

        // Items survive as complete {...} objects even when the array is cut.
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

    /**
     * Visible AI tag prepended to every bot message — bold "*AI* ✦" then two
     * blank lines so the customer always knows a bot wrote it. The stanza
     * biz_bot label is unreliable (WhatsApp drops it for non-approved
     * senders), so the disclosure lives in the text itself.
     */
    private const AI_TAG = "*مساعد سوقلايف AI* ✦\n\n\n";

    /**
     * Last-line pause check right before a send — the AI call takes seconds,
     * and a human send landing mid-generation must still win. Covers every
     * bot reply path, not just the turn-start gate.
     */
    private function humanPauseActive(WhatsAppConversation $conversation): bool
    {
        $conversation->refresh();
        return (bool) ($conversation->ai_disabled_until && $conversation->ai_disabled_until->isFuture());
    }

    /**
     * Fixed opt-out acknowledgment — one last line when a customer says
     * «stop», telling them how to bring the bot back. Static text on
     * purpose: no model call, instant, and the resume hint is exact.
     */
    public function sendOptOutAck(SellerBotSetting $settings, WhatsAppSession $session, WhatsAppConversation $conversation): void
    {
        $this->sendText($settings, $session, $conversation,
            'تمام يا فندم، هسكت دلوقتي — لو احتجتني في أي وقت ابعتلي «اشتغل» ✋');
    }

    private function sendText(SellerBotSetting $settings, WhatsAppSession $session, WhatsAppConversation $conversation, string $text): ?WhatsAppMessage
    {
        if ($this->humanPauseActive($conversation)) {
            $this->log($settings, $conversation, null, 'send_suppressed', 'رد اتولد واتلغى قبل الإرسال — استيلاء بشري');
            return null;
        }
        $msg = WhatsAppMessage::create([
            'user_id' => $settings->user_id,
            'session_id' => $session->id,
            'conversation_id' => $conversation->id,
            'from' => $session->phone_number,
            'to' => $conversation->contact_jid,
            'message' => self::AI_TAG . $text,
            'message_type' => 'text',
            // Marks the row as bot-authored → the send job echoes `autoReply`
            // back through message-sent so the human-takeover pause ignores
            // bot sends. No `ai` stanza flag — a bare <bot biz_bot='1'/> gets
            // silently dropped server-side since 2026-11 (acked, never
            // delivered); the visible AI tag is in the text itself.
            'payload' => ['bot' => true],
            'direction' => 'outgoing',
            'status' => WhatsAppMessage::STATUS_QUEUED,
            'queued_at' => now(),
            'timestamp' => now(),
        ]);

        // isAutoReply=true → skips the 60s anti-ban pacing so replies are instant.
        SendWhatsAppMessageJob::dispatch($msg->id, false, true);

        return $msg;
    }

    /**
     * Send the interactive confirm/cancel message synchronously so a send
     * failure can degrade to the numbered-text fallback. Returns the stored
     * row or null when the engine rejected the send.
     */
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

        // The AI disclosure tag rides inside the body — the stanza-level
        // biz_bot marker gets silently dropped for non-approved senders.
        if (!empty($spec['body']) && is_string($spec['body'])) {
            $spec['body'] = self::AI_TAG . $spec['body'];
        }

        try {
            $res = Http::withHeaders(['Authorization' => 'Bearer ' . config('services.whatsapp.api_key')])
                ->timeout(45)
                ->post("{$engineUrl}/api/whatsapp/send-message", [
                    'sessionId' => $session->nodeUserId(),
                    'to' => $dest,
                    'type' => 'interactive',
                    'content' => $spec,
                    // autoReply echo so the human-takeover pause doesn't mute
                    // the bot on its own send. No `ai` stanza flag — the bare
                    // <bot> marker gets messages silently dropped; the visible
                    // AI tag is in the body text.
                    'autoReply' => true,
                ]);

            $data = $res->json();
            if (!$res->successful() || !($data['success'] ?? false)) {
                Log::warning('SellerBot interactive send rejected: ' . ($data['message'] ?? 'HTTP ' . $res->status()));
                return null;
            }

            $engineId = $data['messageId'] ?? ('out_' . uniqid());
            $bodyText = ($spec['title'] ? $spec['title'] . "\n" : '') . ($spec['body'] ?? '');

            // Serialize against the engine's own message-sent webhook — it
            // fires the moment the send resolves and may beat this write.
            $lockName = 'wa_msg_sent_' . sha1($session->id . '|' . $engineId);
            $locked = (int) (DB::select('SELECT GET_LOCK(?, 10) AS l', [$lockName])[0]->l ?? 0);
            try {
                $row = WhatsAppMessage::where('message_id', $engineId)->first();
                if (!$row) {
                    $row = WhatsAppMessage::create([
                        'user_id' => $userId,
                        'session_id' => $session->id,
                        'conversation_id' => $conversation->id,
                        'from' => $session->phone_number,
                        'to' => $dest,
                        'message' => $bodyText,
                        'message_type' => 'interactive',
                        'payload' => $spec,
                        'message_id' => $engineId,
                        'direction' => 'outgoing',
                        'status' => WhatsAppMessage::STATUS_SENT,
                        'sent_at' => now(),
                        'timestamp' => now(),
                    ]);
                } else {
                    $row->update([
                        'conversation_id' => $row->conversation_id ?: $conversation->id,
                        'payload' => $spec,
                        'message_type' => 'interactive',
                    ]);
                }
            } finally {
                if ($locked) {
                    DB::select('SELECT RELEASE_LOCK(?)', [$lockName]);
                }
            }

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
            return null;
        }
    }

    private function setTyping(WhatsAppSession $session, string $contactJid, bool $composing): void
    {
        try {
            $engineUrl = rtrim(config('services.whatsapp.url', 'http://127.0.0.1:3005'), '/');
            Http::timeout(10)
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

    private function orderSummaryText(SellerBotOrder $order, SellerBotSetting $settings): string
    {
        $lines = ["🧾 ملخص الطلب رقم #{$order->id}:"];
        foreach ((array) $order->items as $item) {
            $qty = (int) ($item['qty'] ?? 1);
            $price = isset($item['price']) ? $this->money($item['price'], $order->currency) : 'حسب المتجر';
            $lines[] = "• {$item['name']} × {$qty} — {$price}";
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
