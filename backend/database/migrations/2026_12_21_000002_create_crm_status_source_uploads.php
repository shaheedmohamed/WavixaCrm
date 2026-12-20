<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// Shared master uploads for multi-segment video statuses. The mobile client
// uploads one compressed source once, then each ≤30s story segment references
// this token while the server trims its own copy. Without this table a 60s
// video was uploaded twice (and a 5min video ten times) just to be trimmed.
return new class extends Migration {
    public function up(): void
    {
        Schema::create('crm_status_source_uploads', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('user_id')->index();
            $table->string('token', 80)->unique();
            $table->string('path', 500);
            $table->string('mime_type', 120)->nullable();
            $table->unsignedBigInteger('size')->default(0);
            $table->timestamp('expires_at')->index();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('crm_status_source_uploads');
    }
};
