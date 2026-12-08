<?php
namespace App\Http\Controllers;
use App\Models\ScriptTag;
class AuditController {
  public function store($shopId, $remoteId) {
    ScriptTag::create(['shop_id' => $shopId, 'remote_id' => $remoteId]);
  }
}
