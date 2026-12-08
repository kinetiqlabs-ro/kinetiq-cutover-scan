export async function action({ admin }) {
  await admin.graphql(
    `#graphql
    query current {
      shop {
        id name email currencyCode
      }
    }
    mutation create {
      scriptTagCreate(input: { src: "https://cdn.example.com/w.js", displayScope: ONLINE_STORE }) { scriptTag { id } }
    }`,
  );
}
