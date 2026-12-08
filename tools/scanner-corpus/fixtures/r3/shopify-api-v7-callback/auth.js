
export async function cb(shopify, req, res) { const { session } = await shopify.auth.callback({ rawRequest: req, rawResponse: res }); return session; }