export async function make(admin, session, thankYou) {
  const tag = new admin.rest.resources.ScriptTag({ session });
  tag.src = "https://x.example/a.js";
  tag.display_scope = thankYou
    ? "order_status"
    : "online_store";
  await tag.save({ update: true });
}
