import { shopifyApp } from "@shopify/shopify-app-react-router/server";
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  hooks: {
    afterAuth: async ({ session }) => {
      await track({ ...session, at: Date.now() });
    },
  },
  future: { unstable_newEmbeddedAuthStrategy: true },
});
