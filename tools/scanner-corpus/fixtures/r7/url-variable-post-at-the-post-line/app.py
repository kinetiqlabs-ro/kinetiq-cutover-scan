def count():
    url = f"https://{shop}/admin/api/2024-07/script_tags/count.json"
    headers = {"X-Shopify-Access-Token": t}
    return requests.get(url, headers=headers).json()

def create():
    url = f"https://{shop}/admin/api/2024-07/script_tags.json"
    headers = {"X-Shopify-Access-Token": t}
    response = requests.post(url, json={"script_tag": tag}, headers=headers)
    return response.json()
