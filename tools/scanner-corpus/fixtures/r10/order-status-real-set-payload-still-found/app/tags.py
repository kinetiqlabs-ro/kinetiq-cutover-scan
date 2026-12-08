import shopify

def add():
    PAYLOAD = {"display_scope": "order_status", "src": "https://x/y.js", "event": "onload"}
    return shopify.ScriptTag.create(PAYLOAD)
