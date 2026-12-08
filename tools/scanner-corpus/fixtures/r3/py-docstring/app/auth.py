
import shopify

def finish_install(shop, params):
    """Finish OAuth: Shopify's /admin/oauth/access_token is called by the client with expiring=1."""
    return my_oauth_client.exchange(shop, params)
