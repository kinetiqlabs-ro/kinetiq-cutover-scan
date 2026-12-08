<?php
function callback($shop, $code) {
    $params = ['client_id' => KEY, 'client_secret' => SECRET, 'code' => $code];
    $params['expiring'] = $useExpiring
        ? '1'
        : '0';
    $res = Http::post("https://{$shop}/admin/oauth/access_token", $params);
    store($res['access_token'], $res['refresh_token']);
}
