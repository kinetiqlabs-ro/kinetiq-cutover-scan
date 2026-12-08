import { ApiVersion, AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  distribution: AppDistribution.ShopifyAdmin,
  future: { expiringOfflineAccessTokens: false },
});
