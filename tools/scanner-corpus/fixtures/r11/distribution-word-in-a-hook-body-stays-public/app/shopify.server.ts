import { AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  distribution: AppDistribution.AppStore,
  hooks: {
    afterAuth: async () => {
      const opts = { distribution: "single_merchant" };
      log(opts);
    },
  },
});
