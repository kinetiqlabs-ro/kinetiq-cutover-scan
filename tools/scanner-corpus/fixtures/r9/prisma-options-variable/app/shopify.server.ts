import { shopifyApp } from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server";
const storageOptions = { tableName: "shopifySession" };
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  sessionStorage: new PrismaSessionStorage(prisma, storageOptions),
  future: { expiringOfflineAccessTokens: true },
});
