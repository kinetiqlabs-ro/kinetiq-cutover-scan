import { shopifyApp } from "@shopify/shopify-app-react-router/server";
import { handlers } from "./webhooks";
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  webhooks: {
    ...handlers
  },
  future: { unstable_newEmbeddedAuthStrategy: true },
});
