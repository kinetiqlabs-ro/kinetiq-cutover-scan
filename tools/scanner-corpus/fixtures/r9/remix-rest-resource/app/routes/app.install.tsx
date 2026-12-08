import { authenticate } from "../shopify.server";
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const scriptTag = new admin.rest.resources.ScriptTag({ session });
  scriptTag.event = "onload";
  scriptTag.src = "https://cdn.example.com/w.js";
  scriptTag.display_scope = "online_store";
  await scriptTag.save({ update: true });
  return null;
};
