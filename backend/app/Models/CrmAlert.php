<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class CrmAlert extends Model
{
    protected $table = 'crm_alerts';

    protected $fillable = [
        'owner_id',
        'type',
        'conversation_id',
        'session_id',
        'title',
        'body',
        'meta',
        'read_at',
    ];

    protected $casts = [
        'meta' => 'array',
        'read_at' => 'datetime',
    ];
}
