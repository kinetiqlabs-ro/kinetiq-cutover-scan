<?php
return [
  'expiring_offline_tokens' => (bool) env('SHOPIFY_EXPIRING_OFFLINE_TOKENS', false),
  'scripttags' => [
    ['src' => 'https://cdn.example.com/w.js', 'event' => 'onload'],
  ],
];
