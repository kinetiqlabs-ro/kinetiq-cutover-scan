export async function install(shop, token) {
  await fetch(`https://${shop}/admin/api/2024-10/script_tags.json`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token }, body: JSON.stringify({ script_tag: { event: 'onload', src: 'https://cdn.example.com/w.js' } }) });
}
