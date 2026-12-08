import { Session } from '@shopify/shopify-api';
export const fromEnv = () => new Session({ id: 'x', shop: 's', state: 'x', isOnline: false, accessToken: process.env.SHOPIFY_ADMIN_TOKEN });
export const fromLiteral = () => new Session({ id: 'x', shop: 's', state: 'x', isOnline: false, accessToken: 'shpat_placeholder' });
export const fromResponse = (data) => new Session({ id: 'x', shop: 's', state: 'x', isOnline: false, accessToken: data.access_token });
export async function refreshAware(db, shop) {
  const r = db.get(shop);
  const { admin } = await shopify.unauthenticated.admin(shop);
  return new Session({ id: 'x', shop, state: 'x', isOnline: false, accessToken: r.access_token });
}
