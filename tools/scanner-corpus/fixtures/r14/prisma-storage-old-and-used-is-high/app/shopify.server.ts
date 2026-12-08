import { shopifyApp } from "@shopify/shopify-app-remix/server";

export const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  future: { expiringOfflineAccessTokens: true },
});
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";

export const sessionStorage = new PrismaSessionStorage(prisma);
