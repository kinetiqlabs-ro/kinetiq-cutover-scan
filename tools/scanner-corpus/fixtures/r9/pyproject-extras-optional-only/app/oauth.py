import shopify

def callback(shop, params):
    session = shopify.Session(shop, "2024-10")
    return session.request_token(params)
