export async function nightly(shop) {
  const row = await db.shop.find({ shop });
  return fetch(`https://${shop}/admin/api/2026-10/graphql.json`, { method: 'POST', headers: { 'X-Shopify-Access-Token': row.accessToken }, body: '{"query":"{shop{name}}"}' });
}
