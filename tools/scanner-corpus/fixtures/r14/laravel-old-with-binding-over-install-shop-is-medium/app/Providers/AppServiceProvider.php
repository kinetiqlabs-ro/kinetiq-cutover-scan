<?php

namespace App\Providers;

class AppServiceProvider
{
    public function register()
    {
        $this->app->bind(\Osiset\ShopifyApp\Actions\InstallShop::class, function ($app) {
            return new \App\Actions\InstallShop();
        });
    }
}
