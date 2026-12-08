
import { RequestedTokenType } from '@shopify/shopify-api';
export async function ex(shopify, shop, sessionToken) {
  const { session } = await shopify.auth.tokenExchange({ shop, sessionToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });
  await db.save(session.shop, session.accessToken);
}