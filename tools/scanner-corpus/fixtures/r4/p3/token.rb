class ShopifyToken
  BASE = { client_id: ENV["KEY"], client_secret: ENV["SECRET"], expiring: 1 }.freeze

  def exchange(shop, code)
    res = HTTParty.post("https://#{shop}/admin/oauth/access_token", body: BASE.merge(code: code))
    save(res["access_token"], res["refresh_token"])
  end

  def refresh(shop, rt)
    HTTParty.post("https://#{shop}/admin/oauth/access_token", body: { client_id: ENV["KEY"], client_secret: ENV["SECRET"], grant_type: "refresh_token", refresh_token: rt })
  end
end
