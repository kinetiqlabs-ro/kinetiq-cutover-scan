from shopify import (
    ScriptTag,
    Shop,
)

def run():
    ScriptTag.create({"src": "https://x/y.js", "event": "onload"})
