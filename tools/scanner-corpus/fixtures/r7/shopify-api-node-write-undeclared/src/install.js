export async function install(shopify) {
  await shopify.scriptTag.create({ event: 'onload', src: 'https://cdn.example.com/widget.js' });
}
