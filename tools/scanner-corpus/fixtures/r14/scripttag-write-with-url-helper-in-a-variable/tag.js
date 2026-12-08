const adminUrl = (shop, p) => `https://${shop}/admin/api/2025-01/${p}`;

export async function register(shop, token, body) {
  const url = adminUrl(shop, 'script_tags.json');
  return fetch(url, { method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body });
}
