import requests


def admin_url(shop, path):
    return f"https://{shop}/admin/api/2025-01/{path}"


def register(shop, token, src):
    return requests.post(
        admin_url(shop, "script_tags.json"),
        headers={"X-Shopify-Access-Token": token},
        json={"script_tag": {"event": "onload", "src": src}},
    )
