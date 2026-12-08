
import requests
def cb(shop, code):
    r = requests.post(f"https://{shop}/admin/oauth/access_token", data={"client_id": CID, "client_secret": SEC, "code": code, "expiring": "1"})
    return r.json()["refresh_token"]
