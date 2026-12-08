class Installer
  def install(session)
    tag = ShopifyAPI::ScriptTag.new
    tag.src = "https://cdn.example.com/w.js"
    tag.display_scope = "online_store"
    tag.save!
  end

  def order_row(order)
    { id: order.id, order_status: order.financial_status }
  end
end
