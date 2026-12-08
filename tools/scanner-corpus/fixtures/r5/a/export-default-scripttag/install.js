export default async function install(session) {
  const tag = new shopify.rest.ScriptTag({ session });
  tag.src = 'https://cdn.example.com/w.js';
  tag.event = 'onload';
  await tag.save({ update: true });
}
const msg = 'Do not call ScriptTag.save in a loop';
