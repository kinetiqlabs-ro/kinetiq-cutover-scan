<?php
class Token {
    private const BASE = ['client_id' => KEY, 'client_secret' => SECRET, 'expiring' => 1];
    public function exchange($shop, $code) {
        $res = Http::asForm()->post("https://{$shop}/admin/oauth/access_token", array_merge(self::BASE, ['code' => $code]));
        $this->save($res['access_token'], $res['refresh_token']);
    }
    public function refresh($shop, $rt) {
        return Http::asForm()->post("https://{$shop}/admin/oauth/access_token", ['client_id' => KEY, 'client_secret' => SECRET, 'grant_type' => 'refresh_token', 'refresh_token' => $rt]);
    }
}
