const toml = ['client_id = "x"', 'name = "x"', '[access_scopes]', 'scopes = "write_script_tags"', ''].join(String.fromCharCode(10));
export const cases = [
{ name: 'py-fstring-var', expect: 'HIGH SCRIPTTAG_REST + NETWORK_ACCESS_MISSING', files: { 'requirements.txt': 'x', 'shopify.app.toml': toml,
  'app/tags.py': `import httpx
async def install_tag(shop, token):
    url = f"https://{shop}/admin/api/2025-01/script_tags.json"
    async with httpx.AsyncClient() as client:
        await client.post(url, json={"script_tag": {"event": "onload", "src": SRC}}, headers={"X-Shopify-Access-Token": token})
` } },
{ name: 'php-var', expect: 'HIGH SCRIPTTAG_REST', files: { 'composer.json': '{}', 'shopify.app.toml': toml,
  'src/Tags.php': `<?php
class Tags {
  public function install($shop, $token) {
    $url = "https://{$shop}/admin/api/2025-01/script_tags.json";
    $res = $this->client->post($url, ['headers' => ['X-Shopify-Access-Token' => $token], 'json' => ['script_tag' => ['event' => 'onload', 'src' => SRC]]]);
    return $res;
  }
}
` } },
{ name: 'go-sprintf', expect: 'HIGH SCRIPTTAG_REST', files: { 'go.mod': 'module x', 'shopify.app.toml': toml,
  'tags.go': `package main
func installTag(shop, token string) error {
	url := fmt.Sprintf("https://%s/admin/api/2025-01/script_tags.json", shop)
	body, _ := json.Marshal(map[string]any{"script_tag": map[string]string{"event": "onload", "src": src}})
	req, _ := http.NewRequest("POST", url, bytes.NewReader(body))
	req.Header.Set("X-Shopify-Access-Token", token)
	_, err := http.DefaultClient.Do(req)
	return err
}
` } },
{ name: 'js-template-var', expect: 'HIGH SCRIPTTAG_REST', files: { 'package.json': '{"name":"x"}', 'shopify.app.toml': toml,
  'tags.js': `export async function installTag(shop, token) {
  const url = °https://§{shop}/admin/api/2025-01/script_tags.json°;
  return fetch(url, { method: 'POST', headers: { 'X-Shopify-Access-Token': token }, body: JSON.stringify({ script_tag: { event: 'onload', src: SRC } }) });
}
` } },
{ name: 'ruby-httparty-var', expect: 'HIGH SCRIPTTAG_REST', files: { 'Gemfile.lock': 'GEM', 'shopify.app.toml': toml,
  'app/tags.rb': `class Tags
  def install(shop, token)
    url = "https://#{shop}/admin/api/2025-01/script_tags.json"
    HTTParty.post(url, headers: { "X-Shopify-Access-Token" => token }, body: { script_tag: { event: "onload", src: SRC } }.to_json)
  end
end
` } },
];
