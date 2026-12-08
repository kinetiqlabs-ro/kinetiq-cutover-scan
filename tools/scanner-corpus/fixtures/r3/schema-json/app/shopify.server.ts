import { shopifyApp } from "@shopify/shopify-app-remix/server";
const shopify = shopifyApp({ future: { expiringOfflineAccessTokens: true } });
export default shopify;
