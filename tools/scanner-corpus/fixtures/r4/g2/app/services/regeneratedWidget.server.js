export async function install(admin) {
  await admin.graphql(`mutation { scriptTagCreate(input: { src: "https://cdn.example.com/w.js" }) { scriptTag { id } } }`);
}
