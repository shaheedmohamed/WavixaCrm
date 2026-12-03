<?php

namespace App\Services\SellerBot;

use App\Models\SellerBotSetting;

class SellerStoreClientFactory
{
    /** @var array<int, SellerStoreClient> */
    private array $clients = [];

    public function for(SellerBotSetting $settings): SellerStoreClient
    {
        return $this->clients[$settings->id] ??= new SellerStoreClient($settings);
    }
}
