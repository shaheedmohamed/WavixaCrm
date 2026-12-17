<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class WhatsAppStatusViewer extends Model
{
    protected $table = 'whatsapp_status_viewers';

    protected $fillable = [
        'status_id',
        'viewer_phone',
        'viewed_at',
        'liked_at',
        'reaction',
    ];

    protected $casts = [
        'viewed_at' => 'datetime',
        'liked_at' => 'datetime',
    ];

    public function status()
    {
        return $this->belongsTo(WhatsAppStatus::class, 'status_id');
    }
}
