import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
const { scriptTag } = prisma;
export const make = () => scriptTag.create({ data: { src: "x" } });
