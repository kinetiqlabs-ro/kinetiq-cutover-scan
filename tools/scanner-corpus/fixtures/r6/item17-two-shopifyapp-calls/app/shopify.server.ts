import { shopifyApp } from "@shopify/shopify-app-react-router/server";
const shopify = shopifyApp({ apiKey: K, future: { expiringOfflineAccessTokens: true } });
export default shopify;
