class Cleanup
  def run(session, id)
    tag = ShopifyAPI::ScriptTag.new(session: session)
    tag.id = id
    tag.destroy
  end
end
