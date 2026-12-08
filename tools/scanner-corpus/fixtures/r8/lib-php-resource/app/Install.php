<?php
use Shopify\Rest\Admin2024_10\ScriptTag;
function install($session) {
    $script_tag = new ScriptTag($session);
    $script_tag->event = "onload";
    $script_tag->src = "https://cdn.example.com/w.js";
    $script_tag->display_scope = "order_status";
    $script_tag->save(true);
}
