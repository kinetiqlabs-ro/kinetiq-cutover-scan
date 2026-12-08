import '@shopify/shopify-api/adapters/node';
export const shopify = shopifyApi({ apiKey: K, apiSecretKey: S, scopes: ['read_products'] });
