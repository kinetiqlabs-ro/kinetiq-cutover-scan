ShopifyApp.configure do |config|
  config.application_name = "x"
  config.script_tags = [
    { event: "onload", src: "https://cdn.example.com/w.js", display_scope: "order_status" }
  ]
end
