def list_tags(shop, token):
    url = f"https://{shop}/admin/api/2025-01/script_tags.json"
    return requests.get(url, headers=H).json()

def create_webhook(shop, token):
    url = f"https://{shop}/admin/api/2025-01/webhooks.json"
    return requests.post(url, json=body, headers=H).json()
