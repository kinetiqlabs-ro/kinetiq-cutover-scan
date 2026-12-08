export async function remember(models, shop, src) {
  return models.scriptTag.create({ shop, src });
}
