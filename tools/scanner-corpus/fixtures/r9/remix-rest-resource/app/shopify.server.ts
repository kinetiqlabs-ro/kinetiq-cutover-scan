import { shopifyApp } from "@shopify/shopify-app-remix/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import { restResources } from "@shopify/shopify-api/rest/admin/2024-07";
import prisma from "./db.server";
const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  restResources,
  sessionStorage: new PrismaSessionStorage(prisma),
  future: { expiringOfflineAccessTokens: true },
});
export default shopify;
export const authenticate = shopify.authenticate;
