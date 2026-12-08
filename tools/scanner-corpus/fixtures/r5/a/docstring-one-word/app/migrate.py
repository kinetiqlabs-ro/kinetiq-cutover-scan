def cleanup(session):
    """
    Replaces ScriptTag.create() calls from v1 with the theme app embed.
    Previously we called
    ScriptTag.save() on install.
    """
    for t in shopify.ScriptTag.find():
        t.destroy()
