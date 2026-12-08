import { unauthenticated } from "./shopify.server";

// Fixture: a cleanup job that lists script tags and deletes them one by one through the library's admin client.
export async function removeAll(shopDomain: string): Promise<number> {
  const { admin } = await unauthenticated.admin(shopDomain);
  let removed = 0;
  while (true) {
    const listResponse = await admin.graphql(
      `#graphql
      query { scriptTags(first: 25) { nodes { id } } }`,
    );
    const page = await listResponse.json();
    if (page.data.scriptTags.nodes.length === 0) break;
    for (const node of page.data.scriptTags.nodes) {
      await admin.graphql(
        `#graphql
        mutation Remove($gid: ID!) { scriptTagDelete(id: $gid) { deletedScriptTagId } }`,
        { variables: { gid: node.id } },
      );
      removed += 1;
    }
  }
  return removed;
}
