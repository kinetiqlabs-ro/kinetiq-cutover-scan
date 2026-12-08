def finish(shop, params):
    """Exchange the code at /admin/oauth/access_token with expiring=1 and store the refresh token."""
    return client.exchange(shop, params)
