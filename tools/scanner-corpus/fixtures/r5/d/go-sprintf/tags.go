package main
func installTag(shop, token string) error {
	url := fmt.Sprintf("https://%s/admin/api/2025-01/script_tags.json", shop)
	body, _ := json.Marshal(map[string]any{"script_tag": map[string]string{"event": "onload", "src": src}})
	req, _ := http.NewRequest("POST", url, bytes.NewReader(body))
	req.Header.Set("X-Shopify-Access-Token", token)
	_, err := http.DefaultClient.Do(req)
	return err
}
