export async function install(shopify, session, order) {
  const tag = new shopify.rest.ScriptTag({ session });
  tag.event = "onload";
  tag.src = "https://cdn.example.com/w.js";
  await tag.save({ update: true });
  log(tag.id, { order_status: order.financial_status });
}
