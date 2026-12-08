const Shopify = require('shopify-api-node');
const shopify = new Shopify({ shopName: 's', accessToken: 't' });
export async function run(id) {
  await shopify.scriptTag   .
    update(id, { src: 'https://x.example/a.js' });
}
