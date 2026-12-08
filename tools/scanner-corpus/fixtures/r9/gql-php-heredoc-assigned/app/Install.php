<?php
function install($client) {
    $query = <<<QUERY
    mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
    QUERY;
    return $client->query(['query' => $query]);
}
