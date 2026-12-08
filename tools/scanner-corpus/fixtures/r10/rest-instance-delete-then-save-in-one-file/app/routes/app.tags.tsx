export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const existing = await admin.rest.resources.ScriptTag.all({ session });
  for (const tag of existing.data) {
    const deleteTag = new admin.rest.resources.ScriptTag({ session });
    deleteTag.id = tag.id;
    await deleteTag.delete();
  }
  const scriptTag = new admin.rest.resources.ScriptTag({ session });
  scriptTag.event = 'onload';
  scriptTag.src = 'https://cdn.example.com/w.js';
  await scriptTag.save({ update: true });
}
