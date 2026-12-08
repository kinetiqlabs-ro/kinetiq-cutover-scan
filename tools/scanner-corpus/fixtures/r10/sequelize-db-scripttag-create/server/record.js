import Shopify from 'shopify-api-node';
export async function remember(db, shop, src) {
  return db.scriptTag.create({ shop, src });
}
