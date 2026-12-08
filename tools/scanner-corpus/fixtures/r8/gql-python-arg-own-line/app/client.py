def create(client, src):
    return client.execute(
        """
        mutation createTag($input: ScriptTagInput!) {
          scriptTagCreate(input: $input) { scriptTag { id } }
        }
        """,
        {"input": {"src": src}},
    )
