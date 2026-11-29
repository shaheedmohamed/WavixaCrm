<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class CrmAlertPref extends Model
{
    protected $table = 'crm_alert_prefs';

    protected $fillable = [
        'owner_id',
        'enabled',
        'alert_wait',
        'wait_minutes',
        'alert_device_down',
        'alert_agent_cap',
        'keywords',
        'daily_report_at',
    ];

    protected $casts = [
        'enabled' => 'boolean',
        'alert_wait' => 'boolean',
        'alert_device_down' => 'boolean',
        'alert_agent_cap' => 'boolean',
        'keywords' => 'array',
    ];
}
