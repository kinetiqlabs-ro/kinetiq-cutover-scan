<?php
namespace App;

use Shopify\Auth\OAuth;
use Shopify\Utils;

class ShopSession {
    public static function idFor(string $shop): string {
        return OAuth::getOfflineSessionId($shop);
    }
}
