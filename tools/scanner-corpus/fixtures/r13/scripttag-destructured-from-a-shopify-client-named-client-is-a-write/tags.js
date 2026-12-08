import Shopify from "shopify-api-node";
const shopifyClient = new Shopify({ shopName: "s", accessToken: "t" });
const { scriptTag } = shopifyClient;
export const make = () => scriptTag.create({ event: "onload", src: "https://x.example/y.js" });
