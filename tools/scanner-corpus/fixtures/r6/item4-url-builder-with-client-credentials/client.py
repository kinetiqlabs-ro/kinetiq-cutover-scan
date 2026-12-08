import requests
def fetch_token(cfg):
    r = requests.post(cfg.token_endpoint, data={"grant_type": "client_credentials", "client_id": cfg.id, "client_secret": cfg.secret})
    return r.json()["access_token"]
