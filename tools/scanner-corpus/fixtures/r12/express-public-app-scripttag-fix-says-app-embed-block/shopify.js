import { shopifyApp } from "@shopify/shopify-app-express";
export const shopify = shopifyApp({ api: { apiVersion: "2024-10" }, future: { expiringOfflineAccessTokens: true } });
