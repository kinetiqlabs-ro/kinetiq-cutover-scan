
import Shopify from '@shopify/shopify-api';
export default async function handler(req, res) {
  const session = await Shopify.Auth.validateAuthCallback(req, res, req.query);
  await store(session.shop, session.accessToken);
}