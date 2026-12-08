package install

import (
	"context"
	goshopify "github.com/bold-commerce/go-shopify/v4"
)

func Install(ctx context.Context, c *goshopify.Client) error {
	_, err := c.ScriptTag.Create(ctx, goshopify.ScriptTag{Event: "onload", Src: "https://cdn.example.com/w.js", DisplayScope: "order_status"})
	return err
}
