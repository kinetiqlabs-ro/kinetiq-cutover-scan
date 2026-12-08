defmodule Auth do
  @moduledoc """
  Requests tokens from /admin/oauth/access_token of a shop.
  """

  @doc """
  Posts to "/admin/oauth/access_token".
  """
  def base_uri(domain) do
    domain |> URI.merge("/admin/oauth/access_token")
  end
end
