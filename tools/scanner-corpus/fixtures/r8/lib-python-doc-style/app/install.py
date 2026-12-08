import shopify
def install():
    tag = shopify.ScriptTag()
    tag.event = "onload"
    tag.src = "https://cdn.example.com/w.js"
    tag.display_scope = "order_status"
    tag.save()
