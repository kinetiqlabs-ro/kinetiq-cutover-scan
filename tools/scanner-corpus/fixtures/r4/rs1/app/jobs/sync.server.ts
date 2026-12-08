import { createAdminApiClient } from '@shopify/admin-api-client';
import prisma from '../db.server';

export async function nightlySync(shop: string) {
  const session = await prisma.session.findFirst({ where: { shop, isOnline: false } });
  const client = createAdminApiClient({ storeDomain: shop, apiVersion: '2026-10', accessToken: session!.accessToken });
  return client.request(`{ shop { name } }`);
}
