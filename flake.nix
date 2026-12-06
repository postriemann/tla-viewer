{
  description = "TLA Viewer: see what your TLA+ specs model, in the browser";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "aarch64-darwin" "x86_64-darwin" "aarch64-linux" "x86_64-linux" ];
      forEachSystem = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in {
      devShells = forEachSystem (pkgs:
        let
          # Playwright's npm package only works with the browser builds made for its exact version,
          # so the shell keeps @playwright/test pinned to the version of these browsers.
          playwright = pkgs.playwright-driver;
          browsers = playwright.browsers.override { withFirefox = false; withWebkit = false; };
        in {
          default = pkgs.mkShell {
            packages = [ pkgs.nodejs_22 ];
            PLAYWRIGHT_BROWSERS_PATH = "${browsers}";
            PLAYWRIGHT_DRIVER_VERSION = playwright.version;
            PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
            PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
            shellHook = ''
              (
                cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
                [ -f package.json ] || exit 0
                npm_quiet="--no-audit --no-fund --loglevel=error"
                pinned=$(node -p "require('./package.json').devDependencies?.['@playwright/test'] ?? '''" 2>/dev/null)
                if [ "$pinned" != "$PLAYWRIGHT_DRIVER_VERSION" ]; then
                  echo "tla-viewer: pinning @playwright/test to $PLAYWRIGHT_DRIVER_VERSION to match the browsers from nixpkgs" >&2
                  npm install $npm_quiet --save-dev --save-exact "@playwright/test@$PLAYWRIGHT_DRIVER_VERSION"
                elif [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
                  echo "tla-viewer: installing npm dependencies" >&2
                  npm ci $npm_quiet
                fi
              )
            '';
          };
        });
    };
}
