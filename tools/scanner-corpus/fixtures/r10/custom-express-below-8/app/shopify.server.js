import { shopifyApp } from "@shopify/shopify-app-express";
export const shopify = shopifyApp({ api: { apiKey: "k", isCustomStoreApp: true } });
