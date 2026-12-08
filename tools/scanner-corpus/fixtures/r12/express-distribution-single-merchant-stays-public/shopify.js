import { shopifyApp } from "@shopify/shopify-app-express";
export const shopify = shopifyApp({ distribution: "single_merchant", api: { apiVersion: "2024-10" } });
