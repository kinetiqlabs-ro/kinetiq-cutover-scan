import { authenticate } from "../shopify.server";

export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const response = await admin.graphql(
    `#graphql
      mutation createTag($input: ScriptTagInput!) {
        scriptTagCreate(input: $input) {
          scriptTag { id }
          userErrors { field message }
        }
      }`,
    { variables: { input: { src: "https://cdn.example.com/w.js", displayScope: "ORDER_STATUS" } } },
  );
  return response.json();
};
