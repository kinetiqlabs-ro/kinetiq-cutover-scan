import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
export async function record(shop, src) {
  await prisma.scriptTag.create({ data: { shop, src } });
}
