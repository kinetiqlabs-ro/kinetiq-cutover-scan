import { shopifyApi } from "@shopify/shopify-api";
export const shopify = shopifyApi({ apiKey: "k", apiSecretKey: "s", isCustomStoreApp: true, adminApiAccessToken: "t" });
export async function cb(req, res) {
  const { session } = await shopify.auth.callback({ rawRequest: req, rawResponse: res });
  return session;
}
