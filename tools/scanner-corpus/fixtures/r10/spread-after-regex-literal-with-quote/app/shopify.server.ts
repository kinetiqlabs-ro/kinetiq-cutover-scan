import { shopifyApp } from "@shopify/shopify-app-remix/server";
import { base, FLAGS, configs } from "./base";
export const shopify = shopifyApp({
  apiKey: "k",
  customShopDomains: [/^[^'"]+[.]example[.]com$/],
  ...base,
});
