<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // Per-session settings for «البياع» — the Trendat sales chatbot.
        Schema::create('seller_bot_settings', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->onDelete('cascade');
            $table->foreignId('session_id')->constrained('whatsapp_sessions')->onDelete('cascade');
            $table->boolean('is_enabled')->default(false);
            $table->string('ai_model')->nullable();
            $table->text('persona')->nullable();
            // SuqLive (متجر تريندات) read-only API wiring.
            $table->string('store_base_url')->nullable();
            $table->string('store_api_key')->nullable();
            $table->string('store_slug')->default('trendat');
            $table->string('store_products_path')->default('/api/bot/products');
            $table->string('store_order_path')->nullable();
            $table->string('store_auth_mode')->default('bearer');
            $table->string('currency')->default('جنيه');
            $table->json('required_fields')->nullable();
            $table->unsignedSmallInteger('context_limit')->default(12);
            $table->timestamps();

            $table->unique(['user_id', 'session_id']);
            $table->index('is_enabled');
        });

        // The bot's own knowledge base — facts/FAQs/policies the owner
        // teaches it from inside CareBot. Never synced to the store DB.
        Schema::create('seller_bot_knowledge', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->onDelete('cascade');
            $table->string('kind')->default('fact');
            $table->string('title');
            $table->text('content');
            $table->boolean('is_enabled')->default(true);
            $table->string('source')->default('manual');
            $table->timestamps();

            $table->index(['user_id', 'is_enabled']);
        });

        // Sales-funnel state machine per WhatsApp conversation.
        Schema::create('seller_bot_conversations', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->onDelete('cascade');
            $table->foreignId('session_id')->constrained('whatsapp_sessions')->onDelete('cascade');
            $table->unsignedBigInteger('whatsapp_conversation_id');
            $table->string('state')->default('idle');
            $table->json('collected')->nullable();
            $table->unsignedBigInteger('active_order_id')->nullable();
            $table->boolean('text_fallback')->default(false);
            $table->timestamp('last_message_at')->nullable();
            $table->timestamps();

            $table->unique(['session_id', 'whatsapp_conversation_id'], 'seller_bot_conv_unique');
            $table->index('state');
        });

        Schema::create('seller_bot_orders', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->onDelete('cascade');
            $table->foreignId('session_id')->constrained('whatsapp_sessions')->onDelete('cascade');
            $table->unsignedBigInteger('conversation_id')->nullable();
            $table->string('customer_jid');
            $table->string('customer_phone')->nullable();
            $table->string('customer_name')->nullable();
            $table->text('address')->nullable();
            $table->text('notes')->nullable();
            $table->json('items')->nullable();
            $table->decimal('total', 10, 2)->nullable();
            $table->string('currency')->default('جنيه');
            $table->string('status')->default('pending_confirmation');
            $table->string('store_order_id')->nullable();
            $table->json('store_response')->nullable();
            $table->string('cancel_reason')->nullable();
            $table->unsignedBigInteger('confirm_message_id')->nullable();
            $table->timestamp('confirmed_at')->nullable();
            $table->timestamp('cancelled_at')->nullable();
            $table->timestamps();

            $table->index(['session_id', 'status']);
            $table->index('conversation_id');
        });

        Schema::create('seller_bot_logs', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->onDelete('cascade');
            $table->foreignId('session_id')->nullable()->constrained('whatsapp_sessions')->onDelete('set null');
            $table->unsignedBigInteger('conversation_id')->nullable();
            $table->unsignedBigInteger('incoming_message_id')->nullable();
            $table->string('event');
            $table->text('detail')->nullable();
            $table->string('ai_model')->nullable();
            $table->unsignedInteger('tokens_in')->nullable();
            $table->unsignedInteger('tokens_out')->nullable();
            $table->timestamps();

            $table->index(['session_id', 'created_at']);
        });

        // Owner ↔ bot coaching thread shown inside the CareBot screen.
        Schema::create('seller_bot_coach_messages', function (Blueprint $table) {
            $table->id();
            $table->foreignId('user_id')->constrained()->onDelete('cascade');
            $table->string('role');
            $table->text('content');
            $table->json('learned')->nullable();
            $table->timestamps();

            $table->index(['user_id', 'created_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('seller_bot_coach_messages');
        Schema::dropIfExists('seller_bot_logs');
        Schema::dropIfExists('seller_bot_orders');
        Schema::dropIfExists('seller_bot_conversations');
        Schema::dropIfExists('seller_bot_knowledge');
        Schema::dropIfExists('seller_bot_settings');
    }
};
