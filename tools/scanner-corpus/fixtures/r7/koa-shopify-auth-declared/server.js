import createShopifyAuth from '@shopify/koa-shopify-auth';
app.use(createShopifyAuth({ accessMode: 'offline' }));
