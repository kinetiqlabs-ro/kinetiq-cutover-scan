import ScriptTag from './models/script-tag.js';
export async function remember(shop, id) {
  const doc = new ScriptTag({ shop, remoteId: id });
  await doc.save();
}
