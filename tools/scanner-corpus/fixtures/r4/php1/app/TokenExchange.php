<?php
namespace App;
class TokenExchange {
    public function exchange($shop, $idToken) {
        $res = Http::asForm()->post("https://{$shop}/admin/oauth/access_token", [
            'client_id' => KEY, 'client_secret' => SECRET,
            'grant_type' => 'urn:ietf:params:oauth:grant-type:token-exchange',
            'subject_token' => $idToken,
            'subject_token_type' => 'urn:ietf:params:oauth:token-type:id_token',
            'requested_token_type' => 'urn:shopify:params:oauth:token-type:offline-access-token',
            'expiring' => '1',
        ]);
        $this->save($res['access_token'], $res['refresh_token']);
    }
    public function refresh($shop, $rt) {
        return Http::asForm()->post("https://{$shop}/admin/oauth/access_token", ['client_id' => KEY, 'client_secret' => SECRET, 'grant_type' => 'refresh_token', 'refresh_token' => $rt]);
    }
}
