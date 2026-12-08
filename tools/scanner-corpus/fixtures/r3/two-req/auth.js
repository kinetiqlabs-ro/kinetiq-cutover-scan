
const TOKEN = (shop) => `https://${shop}/admin/oauth/access_token`;
export async function install(shop, code) {
  return post(TOKEN(shop), { client_id: ID, client_secret: SECRET, code });
}
export async function migrate(shop, token) {
  return post(TOKEN(shop), { client_id: ID, client_secret: SECRET, grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token, subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token', requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token', expiring: '1' });
}
export async function refresh(shop, rt) { return post(TOKEN(shop), { client_id: ID, client_secret: SECRET, grant_type: 'refresh_token', refresh_token: rt }); }
