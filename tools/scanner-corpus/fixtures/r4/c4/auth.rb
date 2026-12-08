def callback(shop, code)
  params = { client_id: KEY, client_secret: SECRET, code: code }
  case ENV["MODE"]
  when "new"
    params[:expiring] = "1"
  end
  res = HTTParty.post("https://#{shop}/admin/oauth/access_token", body: params)
  store(res["access_token"], res["refresh_token"])
end
