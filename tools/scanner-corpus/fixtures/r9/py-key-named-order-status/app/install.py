import shopify

def install(order):
    tag = shopify.ScriptTag()
    tag.src = "https://cdn.example.com/w.js"
    tag.save()
    log(tag.id, {"order_status": order.financial_status})
    log(tag.id, { order_status: order.financial_status })
