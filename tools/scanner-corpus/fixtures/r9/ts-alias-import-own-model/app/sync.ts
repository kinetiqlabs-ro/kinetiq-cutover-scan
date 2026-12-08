import type { ScriptTag as ShopifyScriptTag } from "@shopify/shopify-api/rest/admin/2024-07/script_tag";
import ScriptTag from "../models/script-tag";
export async function remember(shop: string, t: ShopifyScriptTag) {
  await ScriptTag.create({ shop, shopifyId: t.id, src: t.src });
}
