
export async function cleanup(client) {
  const tags = await client.get({ path: 'script_tags' });
  for (const t of tags.body.script_tags) await client.delete({ path: `script_tags/${t.id}` });
  logger.info("Removed legacy tags; we used to POST to script_tags.json");
}