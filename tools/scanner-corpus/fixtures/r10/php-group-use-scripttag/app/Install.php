<?php
use Shopify\Rest\Admin2024_01\{ScriptTag, Shop};

function run($session) {
    $t = new ScriptTag($session);
    $t->src = "https://x/y.js";
    $t->event = "onload";
    $t->save(true);
}
