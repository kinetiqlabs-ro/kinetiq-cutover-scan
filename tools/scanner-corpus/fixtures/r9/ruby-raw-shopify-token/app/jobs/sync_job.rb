class SyncJob < ApplicationJob
  def perform(shop_id)
    shop = Shop.find(shop_id)
    session = ShopifyAPI::Auth::Session.new(shop: shop.shopify_domain, access_token: shop.shopify_token)
    ShopifyAPI::Context.activate_session(session)
    ShopifyAPI::Product.all
  end
end
