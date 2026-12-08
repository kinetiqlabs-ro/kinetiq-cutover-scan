class OauthController < ApplicationController
  APP_NAME = "ShopifyApp"
  def callback
    res = HTTParty.post("https://#{params[:shop]}/admin/oauth/access_token", body: { client_id: ENV["K"], client_secret: ENV["S"], code: params[:code], expiring: 1 })
    Shop.store(params[:shop], res["access_token"], res["refresh_token"])
  end
  def refresh(shop)
    HTTParty.post("https://#{shop.domain}/admin/oauth/access_token", body: { client_id: ENV["K"], client_secret: ENV["S"], grant_type: "refresh_token", refresh_token: shop.refresh_token })
  end
end
