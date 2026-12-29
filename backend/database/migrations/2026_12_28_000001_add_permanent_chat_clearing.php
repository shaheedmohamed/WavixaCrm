<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('whatsapp_conversations', function (Blueprint $table) {
            if (!Schema::hasColumn('whatsapp_conversations', 'cleared_at')) {
                $table->dateTime('cleared_at', 6)->nullable();
            }
            if (!Schema::hasColumn('whatsapp_conversations', 'cleared_before')) {
                $table->dateTime('cleared_before')->nullable()->index();
            }
            if (!Schema::hasColumn('whatsapp_conversations', 'cleared_by')) {
                $table->unsignedBigInteger('cleared_by')->nullable()->index();
            }
        });

        Schema::table('whatsapp_messages', function (Blueprint $table) {
            if (!Schema::hasColumn('whatsapp_messages', 'crm_hidden_at')) {
                $table->dateTime('crm_hidden_at')->nullable()->index();
            }
        });

        Schema::table('crm_conversation_notes', function (Blueprint $table) {
            if (!Schema::hasColumn('crm_conversation_notes', 'crm_hidden_at')) {
                $table->dateTime('crm_hidden_at')->nullable()->index();
            }
        });
    }

    public function down(): void
    {
        Schema::table('whatsapp_conversations', function (Blueprint $table) {
            foreach (['cleared_at', 'cleared_before', 'cleared_by'] as $column) {
                if (Schema::hasColumn('whatsapp_conversations', $column)) {
                    $table->dropColumn($column);
                }
            }
        });

        Schema::table('whatsapp_messages', function (Blueprint $table) {
            if (Schema::hasColumn('whatsapp_messages', 'crm_hidden_at')) {
                $table->dropColumn('crm_hidden_at');
            }
        });

        Schema::table('crm_conversation_notes', function (Blueprint $table) {
            if (Schema::hasColumn('crm_conversation_notes', 'crm_hidden_at')) {
                $table->dropColumn('crm_hidden_at');
            }
        });
    }
};
