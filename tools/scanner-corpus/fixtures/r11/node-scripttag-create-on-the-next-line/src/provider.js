const Shopify = require('shopify-api-node');
class Provider {
  constructor(shop, token) { this.shopify = new Shopify({ shopName: shop, accessToken: token }); }
  install(fileLocation) {
    return this.shopify.scriptTag
      .create({ event: 'onload', src: fileLocation, display_scope: 'all' })
      .then((tag) => tag)
      .catch(() => null);
  }
}
module.exports = Provider;
