import { shopifyApp } from "@shopify/shopify-app-remix/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
export const shopify = shopifyApp({
  apiKey: "k",
  sessionStorage: new PrismaSessionStorage(prisma, { tableName }),
  future: { expiringOfflineAccessTokens: true },
});
