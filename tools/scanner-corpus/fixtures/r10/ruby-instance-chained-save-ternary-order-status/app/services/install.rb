class Install
  def run(session, thanks)
    ShopifyAPI::ScriptTag.create(session: session, event: "onload", src: "https://x/y.js", display_scope: thanks ? "order_status" : "online_store")
  end
end
