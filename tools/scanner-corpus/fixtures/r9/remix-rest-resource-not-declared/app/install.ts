export async function install(admin, session) {
  const tag = new admin.rest.resources.ScriptTag({ session });
  tag.src = "https://cdn.example.com/w.js";
  await tag.save({ update: true });
}
