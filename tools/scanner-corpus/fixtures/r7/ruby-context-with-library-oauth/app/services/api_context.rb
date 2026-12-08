ShopifyAPI::Context.setup(
  api_key: key,
  api_secret_key: secret,
  is_embedded: true
)
ShopifyAPI::Auth::TokenExchange.exchange_token(shop: shop, session_token: t)
