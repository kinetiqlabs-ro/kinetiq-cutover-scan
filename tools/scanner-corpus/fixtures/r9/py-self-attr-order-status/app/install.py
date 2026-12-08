import shopify

class Installer:
    def run(self):
        self.tag = shopify.ScriptTag()
        self.tag.src = "https://cdn.example.com/w.js"
        self.tag.display_scope = "order_status"
        self.tag.save()
