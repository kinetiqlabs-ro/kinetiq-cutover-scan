import { TokenManager } from './kit/tokens/src/index.mjs';
export const tokens = new TokenManager({ clientId: process.env.SHOPIFY_CLIENT_ID, clientSecret: process.env.SHOPIFY_CLIENT_SECRET, store });
