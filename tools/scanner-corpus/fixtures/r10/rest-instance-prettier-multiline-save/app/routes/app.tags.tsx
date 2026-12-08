export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const tag = new admin.rest.resources.ScriptTag({
    session,
  });
  tag.event = "onload";
  tag.src = "https://cdn.example.com/w.js";
  await tag
    .save({ update: true });
}
