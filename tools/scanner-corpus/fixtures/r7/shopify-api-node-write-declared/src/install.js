import Shopify from 'shopify-api-node';
export async function install(shopName, accessToken) {
  const shopify = new Shopify({ shopName, accessToken });
  await shopify.scriptTag.create({ event: 'onload', src: 'https://cdn.example.com/widget.js' });
}
