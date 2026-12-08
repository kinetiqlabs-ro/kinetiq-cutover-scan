import { shopifyApp } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  future: { expiringOfflineAccessTokens: true },
});
