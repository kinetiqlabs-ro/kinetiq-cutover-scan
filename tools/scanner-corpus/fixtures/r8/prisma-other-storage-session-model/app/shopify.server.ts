import { shopifyApp } from "@shopify/shopify-app-react-router/server";
import { RedisSessionStorage } from "@shopify/shopify-app-session-storage-redis";
export default shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  sessionStorage: new RedisSessionStorage(process.env.REDIS_URL),
  future: { expiringOfflineAccessTokens: true },
});
