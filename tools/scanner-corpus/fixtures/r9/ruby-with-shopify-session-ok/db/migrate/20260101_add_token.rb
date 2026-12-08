class AddToken < ActiveRecord::Migration[7.1]
  def change
    add_column :shops, :shopify_token, :string
  end
end
