import { shopifyApp } from "@shopify/shopify-app-react-router/server";
export default shopifyApp({
  ...base,
  future: { expiringOfflineAccessTokens: false },
});
