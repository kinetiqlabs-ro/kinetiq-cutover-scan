import { shopifyApp } from "@shopify/shopify-app-react-router/server";
const BASE = ["read_products"];
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  scopes: [...BASE, "write_products"],
  ...baseConfig,
});
