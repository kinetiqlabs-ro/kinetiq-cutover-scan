
export async function register(base, token, body) {
  return fetch(new URL('script_tags.json', base), { method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body });
}
