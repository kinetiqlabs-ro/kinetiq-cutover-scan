import { shopify } from "../shopify.js";
export async function run(shop) {
  const sessions = await shopify.config.sessionStorage.findSessionsByShop(shop);
  const token = sessions[0].accessToken;
  return fetch(`https://${shop}/admin/api/2024-10/shop.json`, { headers: { "X-Shopify-Access-Token": token } });
}
