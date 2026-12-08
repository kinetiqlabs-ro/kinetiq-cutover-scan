<?php
class Tags {
  public function install($shop, $token) {
    $url = "https://{$shop}/admin/api/2025-01/script_tags.json";
    $res = $this->client->post($url, ['headers' => ['X-Shopify-Access-Token' => $token], 'json' => ['script_tag' => ['event' => 'onload', 'src' => SRC]]]);
    return $res;
  }
}
