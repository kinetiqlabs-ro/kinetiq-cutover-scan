import { shopifyApp } from "@shopify/shopify-app-react-router/server";
import { FLAGS } from "./flags.server";
const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  future: { ...FLAGS },
});
export default shopify;
