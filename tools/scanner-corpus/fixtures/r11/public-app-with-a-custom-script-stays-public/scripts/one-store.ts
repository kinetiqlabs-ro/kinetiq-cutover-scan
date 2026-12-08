import { AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
export const one = shopifyApp({
  apiKey: "k2",
  distribution: AppDistribution.ShopifyAdmin,
});
