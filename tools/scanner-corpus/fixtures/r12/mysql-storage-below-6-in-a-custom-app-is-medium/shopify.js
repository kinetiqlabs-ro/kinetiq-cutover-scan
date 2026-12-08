import { shopifyApp } from "@shopify/shopify-app-express";
export const shopify = shopifyApp({ api: { isCustomStoreApp: true }, future: { expiringOfflineAccessTokens: true } });
