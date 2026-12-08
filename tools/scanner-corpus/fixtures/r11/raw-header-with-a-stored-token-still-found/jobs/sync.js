const axios = require('axios');
exports.sync = async (db, shop) => {
  const row = db.prepare('SELECT * FROM shops WHERE shop = ?').get(shop);
  const accessToken = row.access_token;
  return axios.get(`https://${shop}/admin/products.json`, { headers: { 'X-Shopify-Access-Token': accessToken } });
};
