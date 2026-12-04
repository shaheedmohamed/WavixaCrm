<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Local mirror of one store catalog row — refreshed by the periodic
 * crm:sync-bot-catalog run. `name_search` holds the Arabic-normalized name
 * so token matching works regardless of hamza/taa-marbuta spellings.
 */
class SellerBotProduct extends Model
{
    protected $fillable = [
        'seller_bot_setting_id',
        'product_id',
        'name',
        'name_search',
        'price',
        'old_price',
        'stock',
        'shipping_fee',
        'description',
        'image',
        'url',
        'landing_url',
        'category',
        'offers',
        'synced_at',
    ];

    protected $casts = [
        'offers' => 'array',
        'stock' => 'integer',
        'synced_at' => 'datetime',
    ];

    public function setting(): BelongsTo
    {
        return $this->belongsTo(SellerBotSetting::class, 'seller_bot_setting_id');
    }

    /**
     * Arabic-insensitive normalizer shared by the sync writer and the
     * matcher: lowercase, strip tashkeel, fold hamza/alef/taa-marbuta/ya.
     */
    public static function normalizeName(?string $name): string
    {
        $s = mb_strtolower(trim((string) $name));
        $s = preg_replace('/[\x{064B}-\x{065F}\x{0670}]/u', '', $s) ?? $s;
        $s = str_replace(
            ['أ', 'إ', 'آ', 'ٱ', 'ة', 'ى', 'ؤ', 'ئ'],
            ['ا', 'ا', 'ا', 'ا', 'ه', 'ي', 'و', 'ي'],
            $s
        );
        return trim(preg_replace('/\s+/u', ' ', $s) ?? $s);
    }

    /** Shape the synced row like the live-catalog product arrays the bot uses. */
    public function toCatalogArray(): array
    {
        return [
            'id' => $this->product_id,
            'name' => $this->name,
            'price' => $this->price,
            'old_price' => $this->old_price,
            'stock' => $this->stock,
            'shipping_fee' => $this->shipping_fee,
            'offers' => $this->offers,
            'category' => $this->category,
            'image' => $this->image,
            'url' => $this->url,
            'landing_url' => $this->landing_url,
            'description' => $this->description,
        ];
    }
}
