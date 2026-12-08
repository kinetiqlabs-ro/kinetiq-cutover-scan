export async function refresh(session, id) {
  const tag = new shopify.rest.ScriptTag({ session });
  tag.id = id;
  await tag.reload();
  return tag;
}
