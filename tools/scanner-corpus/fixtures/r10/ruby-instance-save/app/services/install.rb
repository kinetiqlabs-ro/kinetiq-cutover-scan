class Install
  def run(session)
    tag = ShopifyAPI::ScriptTag.new(session: session)
    tag.event = "onload"
    tag.src = "https://cdn.example.com/w.js"
    tag.save!
  end
end
