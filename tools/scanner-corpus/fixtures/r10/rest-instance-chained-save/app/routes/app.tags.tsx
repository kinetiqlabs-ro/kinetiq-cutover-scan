export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  await new admin.rest.resources.ScriptTag({ session }).save({ update: true });
}
