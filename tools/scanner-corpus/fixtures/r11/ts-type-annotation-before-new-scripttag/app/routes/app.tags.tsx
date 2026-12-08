import { ScriptTag } from "@shopify/shopify-api/rest/admin/2025-01";
export async function action({ admin, session }) {
  const tag: ScriptTag = new admin.rest.resources.ScriptTag({ session });
  tag.src = "https://x.example/a.js";
  tag.event = "onload";
  await tag.save({ update: true });
}
