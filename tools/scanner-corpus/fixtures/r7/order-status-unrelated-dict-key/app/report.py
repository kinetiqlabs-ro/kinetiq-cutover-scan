import requests

def store_report(shop, token, orders):
    h = {"X-Shopify-Access-Token": token}
    tags = requests.get(f"https://{shop}/admin/api/2025-01/script_tags.json", headers=h).json()
    rows = [{"id": o["id"], "order_status": o["financial_status"]} for o in orders]
    return {"script_tag_count": len(tags.get("script_tags", [])), "rows": rows}
