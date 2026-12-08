import requests

def install(shop, token):
    payload = {
        "query":
            """
            mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
            """,
    }
    return requests.post(f"https://{shop}/admin/api/2024-10/graphql.json", json=payload, headers={"X-Shopify-Access-Token": token})
