export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const tag = new admin.rest.resources.ScriptTag({ session });
  tag.src = "https://cdn.example.com/w.js";
  tag.display_scope = thankYou ? 'order_status' : 'online_store';
  await tag.save({ update: true });
}
