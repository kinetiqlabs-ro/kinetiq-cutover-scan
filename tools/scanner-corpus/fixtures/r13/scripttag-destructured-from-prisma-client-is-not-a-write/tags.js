import { PrismaClient } from "@prisma/client";
const prismaClient = new PrismaClient();
const { scriptTag } = prismaClient;
export async function remember(shop, src) {
  await scriptTag.create({ data: { shop, src } });
}
