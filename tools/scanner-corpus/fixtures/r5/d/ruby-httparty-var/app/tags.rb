class Tags
  def install(shop, token)
    url = "https://#{shop}/admin/api/2025-01/script_tags.json"
    HTTParty.post(url, headers: { "X-Shopify-Access-Token" => token }, body: { script_tag: { event: "onload", src: SRC } }.to_json)
  end
end
