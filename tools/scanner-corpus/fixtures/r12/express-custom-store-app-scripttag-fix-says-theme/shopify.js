import { shopifyApp } from "@shopify/shopify-app-express";
export const shopify = shopifyApp({ api: { isCustomStoreApp: true, adminApiAccessToken: process.env.T }, future: { expiringOfflineAccessTokens: true } });
