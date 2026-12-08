class ApiContext
  def self.setup!
    ShopifyAPI::Context.setup(
      api_key: key,
      api_secret_key: secret,
      is_embedded: true
    )
  end
  def self.client(token)
    session = ShopifyAPI::Auth::Session.new(shop: shop, access_token: token)
    ShopifyAPI::Clients::Graphql::Admin.new(session: session)
  end
end
