<?php
namespace SocialiteProviders\Shopify;
class Provider {
    protected function getTokenUrl(): string
    {
        return $this->shopifyUrl('/admin/oauth/access_token');
    }
}
