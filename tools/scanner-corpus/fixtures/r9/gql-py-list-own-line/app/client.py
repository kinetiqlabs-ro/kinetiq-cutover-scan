import requests

MUTATIONS = [
    """
    mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
    """,
]

def install(shop, token):
    return requests.post(f"https://{shop}/admin/api/2024-10/graphql.json", json={"query": MUTATIONS[0]}, headers={"X-Shopify-Access-Token": token})
