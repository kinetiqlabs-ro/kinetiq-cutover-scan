opts = Rails.application.config_for(:shopify)
ShopifyAPI::Context.setup(opts)
