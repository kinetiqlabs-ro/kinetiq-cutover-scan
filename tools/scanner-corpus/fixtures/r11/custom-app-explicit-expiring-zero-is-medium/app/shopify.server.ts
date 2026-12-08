import { AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  distribution: AppDistribution.SingleMerchant,
  future: { expiringOfflineAccessTokens: true },
});
