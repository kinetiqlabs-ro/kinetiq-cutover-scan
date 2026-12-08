
class OAuth
  def exchange(shop, code)
    HTTParty.post("https://#{shop}/admin/oauth/access_token", body: { client_id: ENV["ID"], client_secret: ENV["SECRET"], code: code })
  end
end
