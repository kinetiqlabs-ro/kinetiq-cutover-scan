import shopify

def run(tag_id):
    tag = shopify.ScriptTag()
    tag.id = tag_id
    tag.destroy()
