export async function installTag(shop, token) {
  const url = `https://${shop}/admin/api/2025-01/script_tags.json`;
  return fetch(url, { method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body: JSON.stringify({ script_tag: { event: 'onload', src: SRC } }) });
}
