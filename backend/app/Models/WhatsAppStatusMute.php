<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class WhatsAppStatusMute extends Model
{
    protected $table = 'whatsapp_status_mutes';

    protected $fillable = [
        'user_id',
        'poster_phone',
    ];
}
