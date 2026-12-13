class Sigo < Formula
  desc "Manage Sigo accounts, computers, and the local Host daemon"
  homepage "https://github.com/sigoai/sigo"
  url "https://updates.sigo.sh/cli/releases/@@VERSION@@/sigo", using: :nounzip
  version "@@VERSION@@"
  sha256 "@@SHIM_SHA256@@"

  def install
    bin.install "sigo"
  end

  test do
    assert_path_exists bin/"sigo"
  end
end
