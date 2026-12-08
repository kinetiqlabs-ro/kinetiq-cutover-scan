import requests

def run(url):
    return requests.post(url, json={
        "query":
        """mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }""",
    })
