import { shopifyApp } from "@shopify/shopify-app-remix/server";
export default shopifyApp({ future: { expiringOfflineAccessTokens: false } });
