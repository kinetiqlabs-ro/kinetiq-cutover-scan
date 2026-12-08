import httpx
async def install_tag(shop, token):
    url = f"https://{shop}/admin/api/2025-01/script_tags.json"
    async with httpx.AsyncClient() as client:
        await client.post(url, json={"script_tag": {"event": "onload", "src": SRC}}, headers={"X-Shopify-Access-Token": token})
