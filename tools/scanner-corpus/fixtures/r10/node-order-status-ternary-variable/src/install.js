import Shopify from 'shopify-api-node';
const shopify = new Shopify({ shopName: s, accessToken: t });
export async function install(thanks) {
  await shopify.scriptTag.create({
    event: 'onload',
    src: 'https://cdn.example.com/w.js',
    display_scope: thanks ? 'order_status' : 'online_store',
  });
}
