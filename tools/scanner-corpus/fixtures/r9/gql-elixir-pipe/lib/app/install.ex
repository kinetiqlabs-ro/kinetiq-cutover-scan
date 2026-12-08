defmodule App.Install do
  def create(shop) do
    """
    mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
    """
    |> App.Shopify.graphql(shop)
  end
end
