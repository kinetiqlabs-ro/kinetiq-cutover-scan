class ShopifyConfig:
    @property
    def token_endpoint(self) -> str:
        return f"https://{self.shop_domain}/admin/oauth/access_token"
