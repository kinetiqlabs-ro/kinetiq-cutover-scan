package shop

import (
	"context"
	goshopify "github.com/bold-commerce/go-shopify/v4"
)

func Install(ctx context.Context, c *goshopify.Client, src string) error {
	_, err := c.ScriptTag.Create(ctx, goshopify.ScriptTag{Event: "onload", Src: src})
	return err
}
