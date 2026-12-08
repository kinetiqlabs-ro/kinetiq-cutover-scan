export const PROMPT = `You are a Shopify migration assistant. Old apps ran
  mutation { scriptTagCreate(input: { src: "https://x/y.js" }) { scriptTag { id } } }
  and you should replace it.`;
