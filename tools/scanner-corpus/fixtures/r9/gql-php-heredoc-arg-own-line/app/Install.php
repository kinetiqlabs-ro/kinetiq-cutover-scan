<?php
function install($client) {
    $response = $client->query(
        <<<QUERY
        mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
        QUERY
    );
    return $response;
}
