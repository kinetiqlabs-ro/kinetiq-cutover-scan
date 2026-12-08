class Install
  def call(session)
    ShopifyAPI::ScriptTag.create(session: session, src: "https://cdn.example.com/w.js")
  end
end
