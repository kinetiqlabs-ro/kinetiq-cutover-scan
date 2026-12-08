from shopify import ScriptTag as ShopifyScriptTag
from app.models import ScriptTag

def remember(db, shop, tag):
    ScriptTag.create(shop=shop, shopify_id=tag.id, src=tag.src)
    return ShopifyScriptTag
