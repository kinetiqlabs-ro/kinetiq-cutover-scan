import { Session } from '@shopify/shopify-api';
export async function loadOffline(db, shop) {
  const r = db.prepare('SELECT * FROM sessions WHERE shop = ?').get(shop);
  const session = new Session({ id: `offline_${shop}`, shop, state: 'x', isOnline: false, accessToken: r.access_token });
  return new shopify.clients.Graphql({ session });
}
