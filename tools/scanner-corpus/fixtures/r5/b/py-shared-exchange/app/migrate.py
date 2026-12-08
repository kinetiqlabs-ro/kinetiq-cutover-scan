TOKEN_PARAMS = {"client_id": ID, "client_secret": SECRET, "expiring": "1"}
def migrate(shop, token):
    r = requests.post(f"https://{shop}/admin/oauth/access_token", json={**TOKEN_PARAMS, "grant_type": "urn:ietf:params:oauth:grant-type:token-exchange", "subject_token": token, "subject_token_type": "urn:shopify:params:oauth:token-type:offline-access-token"})
    d = r.json()
    return d["access_token"], d["refresh_token"]
def refresh(shop, rt):
    return requests.post(f"https://{shop}/admin/oauth/access_token", data={"client_id": ID, "client_secret": SECRET, "grant_type": "refresh_token", "refresh_token": rt})
