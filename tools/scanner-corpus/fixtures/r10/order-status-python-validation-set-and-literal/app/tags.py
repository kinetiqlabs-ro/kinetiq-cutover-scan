from typing import Literal

_VALID_DISPLAY_SCOPES = {"ONLINE_STORE", "ORDER_STATUS", "ALL"}
_SCOPES: set[Literal["ONLINE_STORE", "ORDER_STATUS"]] = {"ONLINE_STORE", "ORDER_STATUS"}

QUERY = """
mutation scriptTagCreate($input: ScriptTagInput!) {
  scriptTagCreate(input: $input) { scriptTag { id } }
}
"""

def add(client, src, display_scope: Literal["ONLINE_STORE", "ORDER_STATUS"] = "ONLINE_STORE"):
    assert display_scope in _VALID_DISPLAY_SCOPES
    return client.execute(QUERY, {"input": {"src": src, "displayScope": display_scope}})
