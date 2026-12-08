class Installer
  def install(session)
    script_tag = ShopifyAPI::ScriptTag.new(session: session)
    script_tag.event = "onload"
    script_tag.src = "https://cdn.example.com/w.js"
    script_tag.display_scope = "order_status"
    script_tag.save!
  end
end
