import { ApiVersion, AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  distribution: isStore ? AppDistribution.AppStore : AppDistribution.SingleMerchant,
});
