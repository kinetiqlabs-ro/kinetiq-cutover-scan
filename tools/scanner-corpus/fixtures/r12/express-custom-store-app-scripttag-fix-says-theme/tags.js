export const make = (admin) => admin.graphql(`#graphql
  mutation { scriptTagCreate(input: { src: "https://x.example/y.js" }) { scriptTag { id } } }`);
