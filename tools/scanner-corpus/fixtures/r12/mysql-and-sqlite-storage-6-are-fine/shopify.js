import { shopifyApp } from "@shopify/shopify-app-express";
export const shopify = shopifyApp({ future: { expiringOfflineAccessTokens: true } });
