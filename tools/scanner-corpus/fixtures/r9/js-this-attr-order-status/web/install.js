export class Installer {
  async run(shopify, session) {
    this.tag = new shopify.rest.ScriptTag({ session });
    this.tag.src = "https://cdn.example.com/w.js";
    this.tag.display_scope = "order_status";
    await this.tag.save({ update: true });
  }
}
