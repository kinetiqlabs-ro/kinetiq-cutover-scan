<?php
use Shopify\Auth\OAuth;
class Auth { public function cb($cookies, $query) { return OAuth::callback($cookies, $query); } }
