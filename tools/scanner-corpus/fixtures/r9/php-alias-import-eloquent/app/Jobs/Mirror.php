<?php
use App\Models\ScriptTag;
use Shopify\Rest\Admin2024_10\ScriptTag as ShopifyScriptTag;
function mirror($session, $shopId) {
    foreach (ShopifyScriptTag::all($session) as $t) {
        ScriptTag::create(['shop_id' => $shopId, 'src' => $t->src]);
    }
}
