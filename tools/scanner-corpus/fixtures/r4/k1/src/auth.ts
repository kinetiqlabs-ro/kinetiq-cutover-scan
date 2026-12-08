import { shopify } from './shopify';
import { RequestedTokenType } from '@shopify/shopify-api';
export async function exchange(shop: string, idToken: string) {
  const { session } = await shopify.auth.tokenExchange({ shop, sessionToken: idToken, requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });
  await shopify.config.sessionStorage.storeSession(session);
}
export async function getFresh(shop: string) { return shopify.auth.refreshToken({ shop, refreshToken: 'x' }); }
