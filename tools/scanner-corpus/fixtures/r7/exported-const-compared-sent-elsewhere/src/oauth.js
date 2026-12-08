import { SHOPIFY_EXCHANGE_URL } from './constants.js';
export async function callback(shop, code) {
  const res = await fetch('https://' + shop + SHOPIFY_EXCHANGE_URL, { method: 'POST', body: JSON.stringify({ client_id: process.env.KEY, client_secret: process.env.SECRET, code }) });
  return res.json();
}
