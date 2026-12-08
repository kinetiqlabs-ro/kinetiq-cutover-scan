class Install
  def call(session)
    @tag = ShopifyAPI::ScriptTag.new(session: session)
    @tag.src = "https://cdn.example.com/w.js"
    @tag.display_scope = "order_status"
    @tag.save!
  end
end
