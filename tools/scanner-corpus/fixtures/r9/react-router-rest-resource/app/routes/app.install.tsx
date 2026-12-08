import { authenticate } from "../shopify.server";
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const tag = new admin.rest.resources.ScriptTag({ session });
  tag.src = "https://cdn.example.com/w.js";
  await tag.save({ update: true });
  return null;
};
