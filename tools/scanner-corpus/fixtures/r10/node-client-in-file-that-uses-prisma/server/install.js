import { PrismaClient } from '@prisma/client';
import shopify from './shopify.js';
const prisma = new PrismaClient();
export async function install(shop) {
  await prisma.shop.upsert({ where: { shop }, update: {}, create: { shop } });
  await shopify.scriptTag.create({ event: 'onload', src: 'https://cdn.example.com/w.js' });
}
