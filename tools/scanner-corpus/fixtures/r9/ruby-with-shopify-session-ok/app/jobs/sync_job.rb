class SyncJob < ApplicationJob
  def perform(shop_id)
    shop = Shop.find(shop_id)
    shop.with_shopify_session do
      ShopifyAPI::Product.all
    end
  end
end
