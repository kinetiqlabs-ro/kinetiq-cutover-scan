import { shopifyApp } from "@shopify/shopify-app-react-router/server";
const BASE_SCOPES = ["read_products"];
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  scopes: [...BASE_SCOPES, "write_products"],
  future: { unstable_newEmbeddedAuthStrategy: true },
});
