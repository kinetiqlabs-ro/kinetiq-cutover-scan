import requests

TOKEN_PARAMS = {"client_id": KEY, "client_secret": SECRET, "expiring": "1"}


def exchange_code(shop, code):
    r = requests.post(f"https://{shop}/admin/oauth/access_token", data={**TOKEN_PARAMS, "code": code})
    data = r.json()
    save(shop, data["access_token"], data["refresh_token"], data["expires_in"])


def refresh(shop, rt):
    r = requests.post(f"https://{shop}/admin/oauth/access_token", data={"client_id": KEY, "client_secret": SECRET, "grant_type": "refresh_token", "refresh_token": rt})
    return r.json()
