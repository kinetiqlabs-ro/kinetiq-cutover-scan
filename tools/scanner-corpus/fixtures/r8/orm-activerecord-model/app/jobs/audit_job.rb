class AuditJob < ApplicationJob
  def perform(shop_id, remote_id)
    ScriptTag.create!(shop_id: shop_id, remote_id: remote_id, status: "removed")
  end
end
