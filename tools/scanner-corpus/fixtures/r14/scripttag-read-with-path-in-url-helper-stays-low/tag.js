const adminUrl = (shop, p) => `https://${shop}/admin/api/2025-01/${p}`;

export async function list(shop, token) {
  const res = await fetch(adminUrl(shop, 'script_tags.json'), { headers: { 'X-Shopify-Access-Token': token } });
  return res.json();
}
