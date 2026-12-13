<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class AppReleasePing extends Model
{
    protected $fillable = [
        'install_id', 'user_id', 'app_version', 'version_code', 'device',
        'sessions_count', 'session_started_at', 'uptime_seconds', 'last_ping_at',
    ];

    protected $casts = [
        'session_started_at' => 'datetime',
        'last_ping_at' => 'datetime',
    ];
}
