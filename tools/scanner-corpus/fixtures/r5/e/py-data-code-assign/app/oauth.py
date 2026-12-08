import requests
def callback(shop, code):
    data = {"client_id": KEY, "client_secret": SECRET}
    data["code"] = code
    r = requests.post(f"https://{shop}/admin/oauth/access_token", data=data)
    d = r.json()
    save(shop, access_token=d["access_token"], refresh_token=d.get("refresh_token"))
