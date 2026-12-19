<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class CrmSticker extends Model
{
    protected $fillable = [
        'owner_id',
        'sha256',
        'media_url',
        'width',
        'height',
        'is_animated',
        'favorite',
        'last_used_at',
    ];

    protected $casts = [
        'is_animated' => 'boolean',
        'favorite' => 'boolean',
        'last_used_at' => 'datetime',
    ];
}
