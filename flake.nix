{
    description = "vscode-llm-manager: the Conversation pane for Claude Code, and its VS Code / VSCodium view";

    inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

    outputs =
        { self, nixpkgs }:
        let
            systems = [
                "x86_64-linux"
                "aarch64-linux"
                "x86_64-darwin"
                "aarch64-darwin"
            ];
            forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
            version = (builtins.fromJSON (builtins.readFile ./extension/package.json)).version;
        in
        {
            packages = forAllSystems (pkgs: rec {
                # The LLM Manager extension, built from this repo. The plugin half installs through Claude
                # Code's own plugin manager (see the README); this is the editor half, for editors whose
                # extensions come from Nix (home-manager's programs.vscode / programs.vscodium).
                vscode-extension =
                    let
                        built = pkgs.buildNpmPackage {
                            pname = "vscode-llm-manager-build";
                            inherit version;
                            # the whole repo: the extension bundles plugin/core/protocol.ts from beside it
                            src = builtins.path {
                                path = ./.;
                                name = "source";
                            };
                            sourceRoot = "source/extension";
                            npmDepsHash = "sha256-uvTtv4YQtLWfpq8ksiV4t2OnrlT1Uk4IjXqgMNkcPOQ=";
                            # packaging tools pull native modules the build doesn't need
                            npmFlags = [ "--ignore-scripts" ];
                            npmBuildScript = "build";
                            installPhase = ''
                                runHook preInstall
                                mkdir -p $out
                                cp -r package.json README.md dist media $out/
                                cp ../LICENSE $out/LICENSE
                                runHook postInstall
                            '';
                        };
                    in
                    pkgs.runCommand "vscode-extension-beatlink-vscode-llm-manager-${version}"
                        {
                            inherit version;
                            # home-manager's editor module reads these to name the extension's folder
                            passthru = {
                                vscodeExtUniqueId = "beatlink.vscode-llm-manager";
                                vscodeExtPublisher = "beatlink";
                                vscodeExtName = "vscode-llm-manager";
                                vscodeExtVersion = version;
                            };
                            meta = {
                                description = "The Conversation pane for Claude Code, as a view in the editor's right-hand sidebar";
                                homepage = "https://github.com/BeatLink/vscode-llm-manager";
                                license = pkgs.lib.licenses.gpl3Plus;
                            };
                        }
                        ''
                            mkdir -p $out/share/vscode/extensions
                            cp -r ${built} $out/share/vscode/extensions/beatlink.vscode-llm-manager
                        '';
                default = vscode-extension;
            });
        };
}
