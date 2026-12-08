client.execute("""
mutation scriptTagCreate($input: ScriptTagInput!) { scriptTagCreate(input: $input) { scriptTag { id } } }
""")
