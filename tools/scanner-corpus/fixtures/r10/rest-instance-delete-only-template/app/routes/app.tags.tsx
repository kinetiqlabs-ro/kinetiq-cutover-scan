export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const list = await admin.rest.resources.ScriptTag.all({ session });
  for (const t of list.data) {
    const tag = new admin.rest.resources.ScriptTag({ session });
    tag.id = t.id;
    await tag.delete();
  }
  return null;
}
