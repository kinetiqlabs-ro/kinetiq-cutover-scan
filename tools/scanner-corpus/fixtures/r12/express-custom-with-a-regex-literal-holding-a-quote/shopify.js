import { shopifyApp } from "@shopify/shopify-app-express";
const shopify = shopifyApp({
  auth: { path: "/api/auth", callbackPath: "/api/auth/callback".replace(/'/g, "") },
  api: { apiVersion: "2024-10", isCustomStoreApp: true, adminApiAccessToken: process.env.T },
});
export default shopify;
