<?php
function cb($shop, $code) {
  return Http::asForm()->post("https://{$shop}/admin/oauth/access_token", ['client_id' => CID, 'client_secret' => SEC, 'code' => $code, 'expiring' => '1']);
  // refresh_token stored later
}
$x = $resp['refresh_token'];