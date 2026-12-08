import Shopify from "shopify-api-node";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
export async function install(shop, token) {
  const shopify = new Shopify({ shopName: shop, accessToken: token });
  await shopify.scriptTag.create({ event: "onload", src: "https://cdn.example.com/w.js" });
  await prisma.scriptTag.create({ data: { shop, src: "https://cdn.example.com/w.js" } });
}
