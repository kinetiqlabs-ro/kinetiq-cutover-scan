export default async function h(req, res) {
  const session = await Shopify.Auth.validateAuthCallback(req, res, req.query);
}
