import { shopifyApp, BillingInterval } from "@shopify/shopify-app-react-router/server";
import { PLANS } from "./plans";
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  billing: { ...PLANS },
  future: { unstable_newEmbeddedAuthStrategy: true },
});
