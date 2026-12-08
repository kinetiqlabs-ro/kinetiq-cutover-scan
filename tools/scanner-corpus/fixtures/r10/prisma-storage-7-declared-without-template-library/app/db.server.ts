import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
export const sessionStorage = new PrismaSessionStorage(prisma);
