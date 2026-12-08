export async function install(shopify, session) {
  const script_tag = new shopify.rest.ScriptTag({ session });
  script_tag.event = "onload";
  script_tag.src = "https://cdn.example.com/w.js";
  script_tag.display_scope = "order_status";
  await script_tag.save({ update: true });
}
