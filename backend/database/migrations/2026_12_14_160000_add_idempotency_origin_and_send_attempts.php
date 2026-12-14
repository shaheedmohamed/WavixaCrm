<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('whatsapp_messages', function (Blueprint $table) {
            if (!Schema::hasColumn('whatsapp_messages', 'idempotency_key')) {
                $table->string('idempotency_key', 120)->nullable()->after('message_id');
            }
            if (!Schema::hasColumn('whatsapp_messages', 'origin')) {
                $table->string('origin', 32)->nullable()->after('direction');
            }
            $table->unique(['session_id', 'idempotency_key'], 'wa_msgs_sess_idem_unique');
            $table->index(['origin', 'status'], 'wa_msgs_origin_status_idx');
        });

        if (!Schema::hasTable('whatsapp_send_attempts')) {
            Schema::create('whatsapp_send_attempts', function (Blueprint $table) {
                $table->id();
                $table->unsignedBigInteger('whatsapp_message_id')->index();
                $table->unsignedInteger('attempt_no')->default(1);
                $table->string('channel', 32);
                $table->string('idempotency_key', 120)->nullable()->index();
                $table->string('status', 32);
                $table->unsignedSmallInteger('http_status')->nullable();
                $table->string('error_code', 64)->nullable();
                $table->text('error_message')->nullable();
                $table->string('external_message_id', 191)->nullable();
                $table->timestamp('started_at')->nullable();
                $table->timestamp('finished_at')->nullable();
                $table->timestamps();

                $table->foreign('whatsapp_message_id', 'wa_send_attempts_msg_fk')
                    ->references('id')
                    ->on('whatsapp_messages')
                    ->onDelete('cascade');
            });
        }
    }

    public function down(): void
    {
        Schema::dropIfExists('whatsapp_send_attempts');
        Schema::table('whatsapp_messages', function (Blueprint $table) {
            $table->dropUnique('wa_msgs_sess_idem_unique');
            $table->dropIndex('wa_msgs_origin_status_idx');
            $table->dropColumn(['idempotency_key', 'origin']);
        });
    }
};
