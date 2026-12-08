const q = gql`mutation { scriptTagUpdate(id: $id, input: { src: "https://x/w.js" }) { scriptTag { id } } }`;
