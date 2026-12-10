<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SellerBotSetting extends Model
{
    protected $table = 'seller_bot_settings';

    protected $fillable = [
        'user_id',
        'session_id',
        'is_enabled',
        'ai_model',
        'persona',
        'store_base_url',
        'store_api_key',
        'store_slug',
        'store_products_path',
        'store_order_path',
        'store_quote_path',
        'store_auth_mode',
        'currency',
        'required_fields',
        'context_limit',
        'human_pause_minutes',
        'guard_exempt_phones',
        'owner_notify_phone',
    ];

    protected $casts = [
        'is_enabled' => 'boolean',
        'required_fields' => 'array',
        'context_limit' => 'integer',
        'guard_exempt_phones' => 'array',
    ];

    protected $hidden = [
        'store_api_key',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function session(): BelongsTo
    {
        return $this->belongsTo(WhatsAppSession::class, 'session_id');
    }

    /** Fields the bot must collect before it may ask for order confirmation. */
    public function requiredFields(): array
    {
        $fields = $this->required_fields;
        return is_array($fields) && count($fields) ? $fields : ['name', 'address'];
    }
}
