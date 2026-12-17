# AGENTS.md

VoidTube Studio Lite: a small Tauri 2 desktop app. TypeScript + Vite (PIXI, Live2D) in the webview, Rust in the shell.

Read [README.md](README.md), [docs/spec.md](docs/spec.md) and [docs/architecture.md](docs/architecture.md) before changing behavior.

## Checks

Run from the repo root. Small change (docs, one file, a fix):

```sh
bun lint                      # = bun check (type check)
bun fmt --check               # formatting check
bun test                      # frontend unit tests (params, mouth, presets)
cd src-tauri && cargo test    # models.rs unit tests
```

Big change (build config, dependencies, Rust shell, session server, anything that ships):

```sh
bun run build                 # Vite build; fetches public/vendor/ assets if missing
```

## Rules

- Don't add a dependency for a few lines; the stdlib or an installed package is enough.
- Every new Tauri command: add it in `src-tauri/src/lib.rs`, register it in `generate_handler!`, wrap it in `src/backend.ts`.
- New non-trivial logic gets a unit test in `test/` (frontend) or `#[cfg(test)]` (Rust).
- Keep `docs/spec.md` and `docs/architecture.md` in step when behavior or internals change.
- `public/vendor/` is fetched by `vite.config.ts` (Live2D Cubism Core, MediaPipe wasm/model) — never commit it.
- Never log or upload camera, microphone or model files; runtime network use stays on loopback (`127.0.0.1`).
