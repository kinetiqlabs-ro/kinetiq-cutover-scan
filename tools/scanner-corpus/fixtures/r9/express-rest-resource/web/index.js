import shopify from "./shopify.js";
export async function install(session) {
  const tag = new shopify.api.rest.ScriptTag({ session });
  tag.src = "https://cdn.example.com/w.js";
  await tag.save({ update: true });
}
