<?php
use Shopify\Auth\OAuth as ShopifyOAuth;
class AuthController {
  public function callback($request) {
    $session = ShopifyOAuth::callback($request->cookie(), $request->query());
    return $session;
  }
}
