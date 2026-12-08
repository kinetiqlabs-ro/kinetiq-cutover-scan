import { shopifyApp, AppDistribution } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({ apiKey: "k", api: { isCustomStoreApp: true }, distribution: AppDistribution.AppStore });
