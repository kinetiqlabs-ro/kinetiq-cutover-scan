import requests
from .shopify_urls import token_url
def refresh(shop):
    row = load(shop)
    r = requests.post(token_url(shop), data={"client_id": ID, "client_secret": SECRET, "grant_type": "refresh_token", "refresh_token": row.refresh_token})
    save(shop, **r.json())
