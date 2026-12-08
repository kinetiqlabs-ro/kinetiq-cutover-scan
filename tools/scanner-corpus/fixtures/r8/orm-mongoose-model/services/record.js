import { ScriptTag } from '../models/ScriptTag.js';
// keep a local record of the script tags we deleted during the theme app extension migration
export async function recordDeleted(shop, remoteId) {
  await ScriptTag.create({ shop, remoteId, deletedAt: new Date() });
}
