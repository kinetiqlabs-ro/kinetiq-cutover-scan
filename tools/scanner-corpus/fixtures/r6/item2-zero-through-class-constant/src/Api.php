<?php
class Api {
  public function token($code, $shop) {
    $response = $http->post('https://' . $shop . OAuthFlow::ACCESS_TOKEN_POST_PATH, [
      'json' => ['client_id' => $id, 'client_secret' => $secret, 'code' => $code, 'expiring' => 0],
    ]);
    return json_decode((string) $response->getBody(), true);
  }
}
