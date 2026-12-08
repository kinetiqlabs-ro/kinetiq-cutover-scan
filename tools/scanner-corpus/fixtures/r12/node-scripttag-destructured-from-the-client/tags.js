import Shopify from "shopify-api-node";
const shopify = new Shopify({ shopName: "s", accessToken: "t" });
const { scriptTag } = shopify;
export const make = () => scriptTag.create({ event: "onload", src: "https://x.example/y.js" });
