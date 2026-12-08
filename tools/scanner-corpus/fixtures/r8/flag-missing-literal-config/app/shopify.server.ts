import { shopifyApp } from "@shopify/shopify-app-react-router/server";
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  distribution: "app_store",
});
