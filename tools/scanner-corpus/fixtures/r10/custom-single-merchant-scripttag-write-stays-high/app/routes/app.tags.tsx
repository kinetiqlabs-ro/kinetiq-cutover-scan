export async function action({ admin }) {
  await admin.graphql(`#graphql
    mutation { scriptTagCreate(input: { src: "https://cdn.example.com/w.js", displayScope: ONLINE_STORE }) { scriptTag { id } } }`);
}
