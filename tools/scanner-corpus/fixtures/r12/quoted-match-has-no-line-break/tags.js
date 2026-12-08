import Shopify from "shopify-api-node";
const shopify = new Shopify({ shopName: "s", accessToken: "t" });
export const make = () => shopify.scriptTag
    .create({ event: "onload", src: "https://x.example/y.js" });
