<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SellerBotOrder extends Model
{
    protected $table = 'seller_bot_orders';

    public const STATUS_PENDING = 'pending_confirmation';
    public const STATUS_CONFIRMED = 'confirmed';
    public const STATUS_SUBMITTED = 'submitted';
    public const STATUS_SUBMIT_FAILED = 'submit_failed';
    public const STATUS_CANCELLED = 'cancelled';

    protected $fillable = [
        'user_id',
        'session_id',
        'conversation_id',
        'customer_jid',
        'customer_phone',
        'customer_name',
        'address',
        'notes',
        'items',
        'total',
        'currency',
        'status',
        'store_order_id',
        'store_response',
        'cancel_reason',
        'confirm_message_id',
        'confirmed_at',
        'cancelled_at',
        'upsell_sent_at',
    ];

    protected $casts = [
        'items' => 'array',
        'store_response' => 'array',
        'total' => 'decimal:2',
        'confirmed_at' => 'datetime',
        'cancelled_at' => 'datetime',
        'upsell_sent_at' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function session(): BelongsTo
    {
        return $this->belongsTo(WhatsAppSession::class, 'session_id');
    }

    public function conversation(): BelongsTo
    {
        return $this->belongsTo(WhatsAppConversation::class, 'conversation_id');
    }
}
