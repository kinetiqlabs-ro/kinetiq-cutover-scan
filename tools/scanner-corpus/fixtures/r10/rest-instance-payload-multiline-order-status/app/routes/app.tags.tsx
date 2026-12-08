export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  await new admin.rest.resources.ScriptTag({
    session,
    event: "onload",
    src: "https://cdn.example.com/w.js",
    display_scope: "order_status",
  }).save();
}
