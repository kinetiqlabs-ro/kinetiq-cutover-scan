package app

func install(c *Client) error {
	_, err := c.Do(
		`mutation { scriptTagCreate(input: {src: "https://cdn.example.com/w.js"}) { scriptTag { id } } }`,
		nil,
	)
	return err
}
