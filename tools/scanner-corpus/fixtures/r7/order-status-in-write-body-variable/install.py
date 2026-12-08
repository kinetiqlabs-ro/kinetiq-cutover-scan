"""
Installs the snippet via Script Tags API (display_scope=order_status).
"""
def api(method, path, body=None):
    return urlopen(Request(BASE + path, data=body, method=method))

tag_body = {
    "script_tag": {
        "event": "onload",
        "display_scope": "order_status",
    }
}
result, code = api("POST", "/script_tags.json", tag_body)
