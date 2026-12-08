import { ApiVersion, AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
export const shopify = shopifyApp({
  apiKey: "k",
  distribution: AppDistribution.SingleMerchant,
  sessionStorage: new PrismaSessionStorage(prisma),
  future: { expiringOfflineAccessTokens: true },
});
