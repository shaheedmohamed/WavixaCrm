<?php

namespace App\Services\SellerBot;

use App\Models\SellerBotSetting;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Read-only bridge to the SuqLive store (متجر تريندات).
 *
 * The bot only ever READS product data and POSTs a confirmed order — it can
 * never update or delete anything in the store database. Wiring expected
 * from the SuqLive side:
 *
 *   GET  {store_base_url}{store_products_path}?q={query}&limit={n}&store={slug}
 *        auth: "Authorization: Bearer {store_api_key}"   (store_auth_mode=bearer)
 *              "X-API-Key: {store_api_key}"              (store_auth_mode=header)
 *              "?api_key={store_api_key}"                (store_auth_mode=query)
 *        → JSON array OR {data|products|results|items: [...]} of products.
 *
 *   POST {store_base_url}{store_order_path}             (optional — order push)
 *        body: {store, customer:{name,phone,address,notes}, items:[...], total, currency}
 */
class SellerStoreClient
{
    public function __construct(private SellerBotSetting $settings)
    {
    }

    public function isConfigured(): bool
    {
        return !empty($this->settings->store_base_url);
    }

    private function baseUrl(): string
    {
        return rtrim((string) $this->settings->store_base_url, '/');
    }

    private function request(int $timeout = 8)
    {
        $req = Http::timeout($timeout)->acceptJson();
        $key = (string) ($this->settings->store_api_key ?? '');

        if ($key !== '') {
            $mode = $this->settings->store_auth_mode ?: 'bearer';
            if ($mode === 'header') {
                $req = $req->withHeaders(['X-API-Key' => $key]);
            } elseif ($mode !== 'query') {
                $req = $req->withToken($key);
            }
        }

        return $req;
    }

    private function authQuery(): array
    {
        if (($this->settings->store_auth_mode ?: 'bearer') === 'query' && $this->settings->store_api_key) {
            return ['api_key' => $this->settings->store_api_key];
        }
        return [];
    }

    /**
     * Search the store catalog. Returns normalized product rows:
     * [{id, name, price, old_price, stock, description, image, url, category, raw}]
     */
    public function searchProducts(string $query, int $limit = 8): array
    {
        if (!$this->isConfigured()) {
            return [];
        }

        $path = $this->settings->store_products_path ?: '/api/bot/products';
        $params = array_merge($this->authQuery(), [
            'q' => $query,
            'limit' => $limit,
            'store' => $this->settings->store_slug ?: 'trendat',
        ]);

        try {
            $response = $this->request()->get($this->baseUrl() . $path, $params);
            if (!$response->successful()) {
                Log::warning("SellerBot store search failed HTTP {$response->status()}");
                return [];
            }

            return $this->normalizeProductList($response->json());
        } catch (\Throwable $e) {
            Log::warning('SellerBot store search error: ' . $e->getMessage());
            return [];
        }
    }

    /** Push a confirmed order to the store (optional — null when not wired). */
    public function submitOrder(SellerBotOrderPayload $payload): ?array
    {
        $path = trim((string) $this->settings->store_order_path);
        if (!$this->isConfigured() || $path === '') {
            return null;
        }

        $response = $this->request()
            ->asJson()
            ->post($this->baseUrl() . $path, array_merge($this->authQuery(), $payload->toArray()));

        if (!$response->successful()) {
            throw new \RuntimeException('Store order submit failed HTTP ' . $response->status() . ': ' . mb_substr($response->body(), 0, 300));
        }

        $json = $response->json();
        return is_array($json) ? $json : ['raw' => $response->body()];
    }

    /**
     * Price an order without creating it — the store runs the exact same
     * pricing engine as /orders (bundles, governorate detection, per-line
     * shipping fees, COD). Returns {subtotal, shipping_cost, cod_fee, total,
     * governorate_detected, items[]} or an error payload.
     */
    public function getQuote(string $storeSlug, array $items, ?string $address): array
    {
        $path = trim((string) ($this->settings->store_quote_path ?? ''));
        if (!$this->isConfigured() || $path === '') {
            return ['success' => false, 'message' => 'quote path not configured'];
        }

        $body = array_merge($this->authQuery(), [
            'store' => $storeSlug,
            'items' => $items,
            'address' => $address,
        ]);

        $response = $this->request()->asJson()->post($this->baseUrl() . $path, $body);
        $json = $response->json();

        if (is_array($json)) {
            return $json;
        }
        return ['success' => false, 'message' => 'HTTP ' . $response->status() . ': ' . mb_substr($response->body(), 0, 200)];
    }

    /** Connectivity probe used by the settings screen "اختبار الاتصال" button. */
    public function testConnection(): array
    {
        if (!$this->isConfigured()) {
            return ['ok' => false, 'message' => 'store_base_url غير مضبوط'];
        }

        $path = $this->settings->store_products_path ?: '/api/bot/products';
        try {
            $response = $this->request()->timeout(8)->get($this->baseUrl() . $path, array_merge($this->authQuery(), [
                'q' => '',
                'limit' => 5,
                'store' => $this->settings->store_slug ?: 'trendat',
            ]));

            if (!$response->successful()) {
                return [
                    'ok' => false,
                    'message' => 'HTTP ' . $response->status() . ' — ' . mb_substr($response->body(), 0, 200),
                ];
            }

            $products = $this->normalizeProductList($response->json());
            return [
                'ok' => true,
                'message' => 'الاتصال ناجح — ' . count($products) . ' منتج مقروء',
                'sample' => array_slice($products, 0, 3),
            ];
        } catch (\Throwable $e) {
            return ['ok' => false, 'message' => $e->getMessage()];
        }
    }

    /**
     * Map whatever shape the store returns onto the fields the bot needs.
     * Missing keys are tolerated — only `name` and `price` really matter.
     */
    private function normalizeProductList(mixed $json): array
    {
        if (!is_array($json)) {
            return [];
        }

        $list = $json;
        foreach (['data', 'products', 'results', 'items'] as $wrap) {
            if (isset($json[$wrap]) && is_array($json[$wrap])) {
                $list = $json[$wrap];
                break;
            }
        }
        // {data:{data:[...]}} — one more level of pagination wrapper.
        if (isset($list['data']) && is_array($list['data'])) {
            $list = $list['data'];
        }

        $out = [];
        foreach ($list as $row) {
            if (!is_array($row)) {
                continue;
            }
            $pick = fn (array $keys) => collect($keys)
                ->map(fn ($k) => $row[$k] ?? null)
                ->first(fn ($v) => $v !== null && $v !== '');

            $images = $row['images'] ?? null;
            $image = is_array($images) ? ($images[0]['url'] ?? $images[0]['src'] ?? $images[0] ?? null) : null;

            $out[] = [
                'id' => $pick(['id', 'product_id', 'sku', 'code']),
                'name' => (string) ($pick(['name', 'title', 'product_name']) ?? ''),
                'price' => $pick(['price', 'sale_price', 'final_price', 'current_price', 'price_after_discount']),
                'old_price' => $pick(['regular_price', 'compare_at_price', 'old_price', 'price_before_discount']),
                'stock' => $pick(['stock', 'quantity', 'qty', 'in_stock', 'stock_status', 'available']),
                'description' => mb_substr((string) ($pick(['description', 'short_description', 'details']) ?? ''), 0, 500),
                'image' => is_string($image) ? $image : ($row['image'] ?? $row['thumbnail'] ?? null),
                'url' => $pick(['url', 'permalink', 'link']),
                'landing_url' => $row['landing_url'] ?? null,
                'offers' => is_array($row['offers'] ?? null) ? $row['offers'] : null,
                'shipping_fee' => $pick(['shipping_fee', 'extra_shipping', 'shipping_cost', 'shipping_price']),
                'category' => is_array($row['category'] ?? null)
                    ? ($row['category']['name'] ?? null)
                    : $pick(['category', 'category_name']),
            ];
        }

        return array_values(array_filter($out, fn ($p) => $p['name'] !== ''));
    }
}

/**
 * Small value object for the order payload pushed to the store — keeps the
 * contract documented in one place.
 */
class SellerBotOrderPayload
{
    public function __construct(
        public string $store,
        public array $customer,
        public array $items,
        public ?float $total,
        public string $currency,
        public ?string $notes = null,
    ) {
    }

    public function toArray(): array
    {
        return [
            'store' => $this->store,
            'customer' => $this->customer,
            'items' => $this->items,
            'total' => $this->total,
            'currency' => $this->currency,
            'notes' => $this->notes,
            'source' => 'carebot_seller_bot',
        ];
    }
}
