<?php

namespace App\Services;

class ShopifyOfflineTokens
{
    public function exchangeCode(string $shop, string $code): array
    {
        return Http::asForm()->post("https://{$shop}/admin/oauth/access_token", [
            'client_id' => config('shopify-app.api_key'),
            'client_secret' => config('shopify-app.api_secret'),
            'code' => $code,
            'expiring' => 1,
        ])->json();
    }
}
