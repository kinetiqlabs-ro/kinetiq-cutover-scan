ShopifyAPI::Context.setup(
  api_key: ENV["SHOPIFY_API_KEY"],
  api_secret_key: ENV["SHOPIFY_API_SECRET"],
  scope: "read_products",
  is_embedded: true,
  api_version: "2025-10",
  **EXTRA_OPTIONS_OF_NO_INTEREST_BELOW_THE_KEYS
)
