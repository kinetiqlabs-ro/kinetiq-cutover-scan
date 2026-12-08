<?php
class Oauth {
  private function defaults() { return ['client_id' => $this->id, 'client_secret' => $this->secret, 'expiring' => 1]; }
  public function callback($shop, $code) {
    $res = $this->http->post("https://{$shop}/admin/oauth/access_token", ['form_params' => array_merge($this->defaults(), ['code' => $code])]);
    $d = json_decode($res->getBody(), true);
    return [$d['access_token'], $d['refresh_token']];
  }
  public function refresh($shop, $rt) {
    return $this->http->post("https://{$shop}/admin/oauth/access_token", ['form_params' => ['client_id' => $this->id, 'client_secret' => $this->secret, 'grant_type' => 'refresh_token', 'refresh_token' => $rt]]);
  }
}
