const adminUrl = (shop, p) => `https://${shop}/admin/api/2025-01/${p}`;

export const register = (shop, token, src) =>
  axios.post(adminUrl(shop, 'script_tags.json'), { script_tag: { event: 'onload', src } }, { headers: { 'X-Shopify-Access-Token': token } });
