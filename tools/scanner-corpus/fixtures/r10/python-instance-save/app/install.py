import shopify

def run():
    tag = shopify.ScriptTag()
    tag.event = "onload"
    tag.src = "https://x/y.js"
    tag.save()
