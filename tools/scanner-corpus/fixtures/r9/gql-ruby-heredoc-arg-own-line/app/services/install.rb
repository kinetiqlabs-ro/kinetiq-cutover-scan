class Install
  def call(client)
    client.query(
      <<~GRAPHQL
        mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
      GRAPHQL
    )
  end
end
