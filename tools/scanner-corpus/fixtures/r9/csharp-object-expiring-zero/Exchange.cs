class Exchange {
    void Run(string shop, string code) {
        var body = new TokenRequest {
            ClientId = id,
            ClientSecret = secret,
            Code = code,
            Expiring = 0,
        };
        Post("https://" + shop + "/admin/oauth/access_token", body);
    }
}
