import shopify
def install():
    shopify.ScriptTag.create({"event": "onload", "src": "https://cdn.example.com/w.js"})
