#!/bin/bash
# Manual preparation for the Settings trial, on an Apple Silicon development Mac.
set -euo pipefail
if [[ "$(uname -sm)" != "Darwin arm64" ]]; then
  echo "Cet essai nécessite un Mac Apple Silicon." >&2
  exit 1
fi
case "${1:-both}" in
  harrier|qwen|both|engine) choice="${1:-both}" ;;
  *) echo "Usage: $0 [harrier|qwen|both|engine DESTINATION]" >&2; exit 2 ;;
esac

cache="$HOME/Library/Caches/Blok/embedding-trial/v1"
mkdir -p "$cache"
stage="$(mktemp -d "$cache/.prepare.XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
verified() {
  [[ -f "$1" ]] && [[ "$(shasum -a 256 "$1" | cut -d ' ' -f 1)" == "$2" ]]
}
fetch_verified() {
  local url="$1" file="$2" digest="$3"
  if verified "$file" "$digest"; then return; fi
  curl -fL --retry 2 "$url" -o "$stage/download"
  verified "$stage/download" "$digest" || { echo "Empreinte inattendue pour $file" >&2; exit 1; }
  mv "$stage/download" "$file"
}

release=llama-b12823
if [[ "$choice" == engine || ! -x "$cache/llama-embedding" || ! -d "$cache/$release" ]]; then
  fetch_verified "https://github.com/ggml-org/llama.cpp/releases/download/b12823/$release-bin-macos-arm64.tar.gz" \
    "$stage/runtime.tgz" 709005367a1fa0e3bc025355a956b8cdb0e9eeea70f70ed9e9c5b1a04fff483a
  fetch_verified "https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/b12823" \
    "$stage/source.tgz" bdd3f9901f8a83b6618cc07a72a5ef9376612f51a4af71cd1a2bf129a9a61db5
  tar -xzf "$stage/runtime.tgz" -C "$stage"
  tar -xzf "$stage/source.tgz" -C "$stage"
  # The release ships the dynamic libraries. Build the embedding example from the same tag.
  (
    cd "$stage/llama.cpp-b12823"
    xcrun clang++ -O2 -std=c++17 -Iinclude -Icommon -Iggml/include -Ivendor -Iggml/src -Itools/mtmd \
      -L"$stage/$release" "-Wl,-rpath,@executable_path/$release" examples/embedding/embedding.cpp \
      -lllama-common -lllama -lggml -lggml-base -o "$stage/llama-embedding"
  )
  if [[ "$choice" == engine ]]; then
    dest="${2:?Répertoire du moteur requis}"
    mkdir -p "$dest/$release"
    cp "$stage/llama-embedding" "$dest/"
    for lib in ggml ggml-base ggml-cpu ggml-blas ggml-metal ggml-rpc llama llama-common mtmd; do
      cp -L "$stage/$release/lib$lib.1.dylib" "$dest/$release/"
    done
    # The workspace index runs the release's own server next to its libraries (rpath @loader_path).
    cp "$stage/$release/llama-server" "$stage/$release/libllama-server-impl.dylib" "$dest/$release/"
    cp "$stage/$release/LICENSE" "$dest/"
    exit 0
  fi
  if [[ ! -d "$cache/$release" ]]; then mv "$stage/$release" "$cache/$release"; fi
  mv "$stage/llama-embedding" "$cache/llama-embedding"
fi
if [[ "$choice" != qwen ]]; then
  fetch_verified "https://huggingface.co/mradermacher/harrier-oss-v1-0.6b-GGUF/resolve/d79decec1ab9442e969e79804515b9c31683d30e/harrier-oss-v1-0.6b.Q8_0.gguf" \
    "$cache/harrier.gguf" ba2c9408f82cfdb73aaf70aaea9f125f3fb24c5e76ce0efb469e1530e5ec53e4
fi
if [[ "$choice" != harrier ]]; then
  fetch_verified "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf" \
    "$cache/qwen.gguf" 06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439
fi
echo "Essai prêt dans $cache"
