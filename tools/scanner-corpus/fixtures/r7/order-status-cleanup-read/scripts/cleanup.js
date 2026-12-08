// Remove the legacy order-status script tags that stopped running in August 2026.
export async function cleanup(shop, token) {
  const headers = { 'X-Shopify-Access-Token': token };
  const res = await fetch(`https://${shop}/admin/api/2025-01/script_tags.json`, { headers });
  const { script_tags } = await res.json();
  for (const tag of script_tags) {
    if (tag.display_scope === 'order_status' || tag.display_scope === 'all') {
      await fetch(`https://${shop}/admin/api/2025-01/script_tags/${tag.id}.json`, { method: 'DELETE', headers });
    }
  }
}
