TOKEN_URL = "https://SHOP/admin/oauth/access_token".freeze
class Oauth
  def callback(shop, code)
    res = Net::HTTP.post_form(URI(TOKEN_URL.sub("SHOP", shop)), client_id: ID, client_secret: SECRET, code: code)
    JSON.parse(res.body)["access_token"]
  end
end
