import requests
from .shopify_urls import token_url
def callback(shop, code):
    r = requests.post(token_url(shop), data={"client_id": ID, "client_secret": SECRET, "code": code, "expiring": "1"})
    d = r.json()
    save(shop, d["access_token"], d["refresh_token"])
