<?php
namespace App\Http\Controllers;
class AuditController {
  public function show($shop) {
    $legacy = $this->legacyTags($shop);
    return response()->json(['script_tags' => [ 'count' => count($legacy), 'items' => $legacy ]]);
  }
}
