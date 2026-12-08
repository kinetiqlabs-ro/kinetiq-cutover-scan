import { ApiVersion, AppDistribution, shopifyApp } from "@shopify/shopify-app-remix/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiVersion: ApiVersion.October24,
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.SingleMerchant,
  future: { expiringOfflineAccessTokens: true },
});
export default shopify;
