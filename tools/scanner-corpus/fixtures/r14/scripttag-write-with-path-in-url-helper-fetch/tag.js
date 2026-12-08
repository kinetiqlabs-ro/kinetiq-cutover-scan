const adminUrl = (shop, p) => `https://${shop}/admin/api/2025-01/${p}`;

export async function register(shop, token, src) {
  const res = await fetch(adminUrl(shop, 'script_tags.json'), {
    method: 'POST',
    headers: { 'X-Shopify-Access-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ script_tag: { event: 'onload', src, display_scope: 'online_store' } }),
  });
  return res.json();
}
