class Client
  def build(shop)
    ShopifyAPI::Clients::Rest::Admin.new(session: ShopifyAPI::Auth::Session.new(:shop => shop.domain, :access_token => shop.shopify_token))
  end
end
