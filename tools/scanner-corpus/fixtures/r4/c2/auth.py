import requests

def callback(shop, code):
    payload = {"client_id": KEY, "client_secret": SECRET, "code": code, "expiring": "1"} if settings.EXPIRING else {"client_id": KEY, "client_secret": SECRET, "code": code}
    r = requests.post(f"https://{shop}/admin/oauth/access_token", data=payload)
    data = r.json()
    store(data["access_token"], data["refresh_token"])

def refresh(shop, rt):
    return requests.post(f"https://{shop}/admin/oauth/access_token", data={"client_id": KEY, "client_secret": SECRET, "grant_type": "refresh_token", "refresh_token": rt})
