class Notes
  def call
    puts <<~QUERY
      Old code ran this:
      mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }
    QUERY
  end
end
