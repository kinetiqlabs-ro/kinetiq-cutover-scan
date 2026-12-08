import { Session } from '@shopify/shopify-api';
export async function loadOffline(rows, shop) {
  return new Session({
    id: `offline_${shop}`,
    shop,
    state: 'x',
    isOnline: false,
    accessToken:
      rows[0].accessToken,
  });
}
