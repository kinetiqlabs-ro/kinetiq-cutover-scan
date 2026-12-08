class Sync
  def call(shop)
    ScriptTag.where(shop: shop).find_each do |t|
      t.update(active: false)
    end
    ScriptTag.save
  end
end
