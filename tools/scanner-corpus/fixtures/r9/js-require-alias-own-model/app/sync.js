const { ScriptTag: ShopifyScriptTag } = require("@shopify/shopify-api/rest/admin/2024-07/script_tag");
const ScriptTag = require("../models/script-tag");
async function remember(shop, t) {
  await ScriptTag.create({ shop, shopifyId: t.id, src: t.src });
}
module.exports = { remember, ShopifyScriptTag };
