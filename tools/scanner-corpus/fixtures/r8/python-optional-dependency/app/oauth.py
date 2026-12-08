import requests
class ShopifyOAuth:
    def callback(self, shop, code):
        token = self.request_token(shop, code)
        return token
    def request_token(self, shop, code):
        r = requests.post(f"https://{shop}/admin/oauth/access_token", data={"client_id": CID, "client_secret": SEC, "code": code, "expiring": "1"})
        return r.json()
