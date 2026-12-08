import { shopifyApp } from "@shopify/shopify-app-express";
export const other = shopifyApp({ api: { apiKey: "k", scopes: ["read_products"] } });
