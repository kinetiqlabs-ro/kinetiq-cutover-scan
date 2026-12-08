const axios = require('axios');
exports.callback = async (req, res) => {
  const { shop, code } = req.query;
  const response = await axios.post(`https://${shop}/admin/oauth/access_token`, { client_id: process.env.ID, client_secret: process.env.SECRET, code, expiring: 1 });
  const accessToken = response.data.access_token;
  const check = await axios.get(`https://${shop}/admin/shop.json`, { headers: { 'X-Shopify-Access-Token': accessToken } });
  res.json(check.data);
};
