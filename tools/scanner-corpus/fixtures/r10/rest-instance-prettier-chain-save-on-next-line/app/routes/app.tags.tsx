export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const tag = new admin.rest.resources.ScriptTag({ session });
  await tag
    .save({ update: true });
}
