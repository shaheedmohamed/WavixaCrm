<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class SellerBotConversation extends Model
{
    protected $table = 'seller_bot_conversations';

    public const STATE_IDLE = 'idle';
    public const STATE_COLLECTING = 'collecting';
    public const STATE_AWAITING_CONFIRMATION = 'awaiting_confirmation';
    public const STATE_NEGOTIATING = 'negotiating';
    public const STATE_CONFIRMED = 'confirmed';

    protected $fillable = [
        'user_id',
        'session_id',
        'whatsapp_conversation_id',
        'state',
        'collected',
        'last_products',
        'memory',
        'last_incoming_id',
        'active_order_id',
        'text_fallback',
        'last_message_at',
    ];

    protected $casts = [
        'collected' => 'array',
        'last_products' => 'array',
        'memory' => 'array',
        'text_fallback' => 'boolean',
        'last_message_at' => 'datetime',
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
        return $this->belongsTo(WhatsAppConversation::class, 'whatsapp_conversation_id');
    }

    public function activeOrder(): BelongsTo
    {
        return $this->belongsTo(SellerBotOrder::class, 'active_order_id');
    }
}
