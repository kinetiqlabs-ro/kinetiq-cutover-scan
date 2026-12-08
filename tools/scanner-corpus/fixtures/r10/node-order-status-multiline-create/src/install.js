import Shopify from 'shopify-api-node';
const shopify = new Shopify({ shopName: s, accessToken: t });
export async function install() {
  await shopify.scriptTag.create({
    event: 'onload',
    src: 'https://cdn.example.com/w.js',
    display_scope: 'order_status',
  });
}
