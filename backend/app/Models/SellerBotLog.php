<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class SellerBotLog extends Model
{
    protected $table = 'seller_bot_logs';

    protected $fillable = [
        'user_id',
        'session_id',
        'conversation_id',
        'incoming_message_id',
        'event',
        'detail',
        'ai_model',
        'tokens_in',
        'tokens_out',
    ];
}
