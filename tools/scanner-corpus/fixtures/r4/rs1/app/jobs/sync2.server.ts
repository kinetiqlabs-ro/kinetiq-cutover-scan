import shopify from '../shopify.server';
export async function job2(shop: string) {
  const session = await shopify.sessionStorage.loadSession(shopify.api.session.getOfflineId(shop));
  const admin = new shopify.api.clients.Graphql({ session: session! });
  return admin.request(`{ shop { name } }`);
}
