<?php

namespace App\Console\Commands;

use App\Models\SellerBotProduct;
use App\Models\SellerBotSetting;
use App\Services\SellerBot\SellerStoreClient;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Log;

/**
 * Mirror the whole store catalog into seller_bot_products. The store's
 * /api/bot/products?q= endpoint is a strict phrase match that routinely
 * misses products the customer asks about — a local copy lets the bot
 * token-match reliably and always know new arrivals.
 */
class SyncSellerBotCatalog extends Command
{
    protected $signature = 'crm:sync-bot-catalog {--settings= : Sync one seller_bot_settings id only}';

    protected $description = 'Sync the Trendat product catalog into seller_bot_products for every enabled bot';

    public function handle(): int
    {
        // Sync every configured store — disabled bots included — so the
        // mirror stays warm and the first re-enabled turn sees fresh data.
        $q = SellerBotSetting::whereNotNull('store_base_url');
        if ($id = $this->option('settings')) {
            $q->where('id', (int) $id);
        }

        $synced = 0;
        foreach ($q->get() as $settings) {
            $products = (new SellerStoreClient($settings))->searchProducts('', 500);
            if (!$products) {
                Log::warning("SellerBot catalog sync: no products returned for settings #{$settings->id}");
                continue;
            }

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

            // Anything the store stopped listing is gone — stale rows would
            // make the bot sell delisted items.
            SellerBotProduct::where('seller_bot_setting_id', $settings->id)
                ->whereNotIn('product_id', $seen)
                ->delete();

            $synced++;
            $this->info("settings #{$settings->id}: " . count($seen) . ' منتج');
        }

        return $synced > 0 ? self::SUCCESS : self::FAILURE;
    }
}
