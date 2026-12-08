import { shopifyApp, AppDistribution } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  isCustomStoreApp: true,
  distribution: AppDistribution.AppStore,
});
