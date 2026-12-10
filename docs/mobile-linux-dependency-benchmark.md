# Mobile Linux package comparison

Measured 2026-09-26 against the `stable-25_05` Nix channel in this workspace. The old package list comes from the parent of commit `6d98870` (`.replit`); the reduced list is the current `.replit`. All application code, `pnpm-lock.yaml`, Node dependencies, and Nix channel were held constant. The old list has 31 package roots; the reduced list has 25. The removed roots are `fontconfig`, `freetype`, `xorg.libXrender`, `xorg.libXi`, `xorg.libXcursor`, and `xorg.libXinerama`.

## Results

| Measurement | Old | Reduced | Difference |
| --- | ---: | ---: | ---: |
| Nix package roots | 31 | 25 | −6 |
| Nix closure paths, including the generated package environment | 188 | 186 | −2 |
| Nix closure size (`nix path-info --closure-size`, bytes) | 1,232,940,440 | 1,232,600,248 | −340,192 (−0.028%) |
| Copy closure into a **new, empty** local Nix store, one completed run each | 12.324 s | 9.317 s | −3.007 s in this run |
| React Native DevTools launcher check | Pass | Pass | No difference observed |
| Expo Metro start (`Waiting on http://localhost:8099`) | Pass, 3.030 s | Pass, 3.036 s | No meaningful difference observed |

The two closures share 185 paths. Relative to the reduced closure, the old closure adds `fontconfig-2.16.0-bin` and `libXi-1.8.2-man`, as well as its own generated environment path; the reduced closure substitutes its own environment path. Other removed roots were already transitively present. Closure size is the sum of Nix store path NAR sizes, **not** a measure of the bytes a fresh Replit workspace would download.

## Procedure and limitations

The package sets were evaluated from the same `<nixpkgs>` channel with `pkgs.buildEnv`, using `pkgs.lib.attrByPath (pkgs.lib.splitString "." name) null pkgs` to resolve the dotted `xorg.*` attributes. The resulting environments were built with `nix build --impure --no-link --expr ...`. The closure was measured with `nix path-info --json --closure-size` and `nix path-info --json --recursive`. Each timed copy used `nix copy --no-check-sigs --to 'local?root=/tmp/mobile-nix-bench-<variant>-trial2' <environment-path>` into a different empty local store. Signature checking was disabled because the generated `buildEnv` paths are locally built and unsigned. The copy source was the **already populated local Nix store**, not a remote cache; its duration measures local store materialization, not fresh network download or full Replit setup.

The first copy attempts failed signature checking after partially filling their destination stores. Completion of those destinations took 0.391 s (old) and 0.352 s (reduced), so those times were excluded. In the completed empty-store pair, reduced ran first and old second. An attempted third pass reached the temporary disk quota and was discarded. The order, OS page cache, available disk, and concurrent load can each affect timings more than the 340 KB closure difference. One valid pair is not a reliable estimate of setup-time savings.

Both checks ran from the same checkout and installed Node dependencies, with each Nix environment selected via `nix shell <environment-path> --command ...`. DevTools ran `pnpm --filter @workspace/blank-expo-app check:devtools`. Expo ran `CI=1 EXPO_OFFLINE=1 pnpm --filter @workspace/blank-expo-app exec expo start --localhost --port 8099`; startup was counted when the log printed `Waiting on http://localhost:8099`. These are launcher/startup smoke checks, not a device connection or full mobile preview test. They reuse the host's Node installation, downloaded DevTools binary, ambient libraries, and caches.

**Conclusion:** The reduced declaration retains the two startup checks and reduces the package closure by only 340,192 bytes. This local experiment does **not** establish that a fresh Replit mobile workspace sets up faster, nor quantify fresh network downloads. A true cold-workspace comparison requires separately provisioned, otherwise-identical Replit workspaces (ideally multiple alternating runs) and observation of their complete setup times and remote cache transfer sizes; those cannot be created or measured from this single workspace.