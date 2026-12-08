import Shopify from 'shopify-api-node';
const shopify = new Shopify({ shopName: s, accessToken: t });
const VALID_SCOPES = ['online_store', 'order_status'];
export async function install(order) {
  await shopify.scriptTag.create({
    event: 'onload',
    src: 'https://cdn.example.com/w.js',
    meta: { order_status: order.financial_status },
  });
}
