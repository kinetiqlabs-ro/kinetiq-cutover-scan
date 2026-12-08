<?php
function notes() {
    echo <<<TEXT
    Old code ran this:
    mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
    TEXT;
}
