#!/usr/bin/env bash

set -euo pipefail

repo_dir="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
app_name="${FLY_APP:-andromeda-list}"
platform="${DOCKER_PLATFORM:-linux/amd64}"
andromeda_version="${ANDROMEDA_VERSION:-latest}"
image_tag="${IMAGE_TAG:-deploy-$(date -u +%Y%m%d%H%M%S)}"
image="registry.fly.io/${app_name}:${image_tag}"

usage() {
  printf '%s\n' \
    "Build and deploy Andromeda Lists." \
    "" \
    "Usage: ./deploy-list-app.sh" \
    "" \
    "Optional environment variables:" \
    "  FLY_APP          Fly app name (default: andromeda-list)" \
    "  DOCKER_PLATFORM  Image platform (default: linux/amd64)" \
    "  ANDROMEDA_VERSION  GitHub release tag or latest (default: latest)" \
    "  IMAGE_TAG        Registry tag (default: deploy-<UTC timestamp>)"
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

if [[ $# -ne 0 ]]; then
  usage >&2
  exit 2
fi

for command_name in docker fly; do
  if ! command -v "${command_name}" >/dev/null 2>&1; then
    printf 'Missing required command: %s\n' "${command_name}" >&2
    exit 1
  fi
done

if ! docker info >/dev/null 2>&1; then
  printf 'Docker is not running. Start Docker Desktop and try again.\n' >&2
  exit 1
fi

if [[ "${andromeda_version}" == "latest" ]]; then
  resolved_url="$(curl -fsSI -o /dev/null -w '%{redirect_url}' https://github.com/tryandromeda/andromeda/releases/latest)"
  if [[ -n "${resolved_url}" ]]; then
    andromeda_version="${resolved_url##*/}"
  fi
fi

printf 'Building %s (Andromeda %s)\n' "${image}" "${andromeda_version}"
# Authenticate immediately before pushing so registry credentials stay fresh.
docker buildx build \
  --platform "${platform}" \
  --no-cache-filter download,app \
  --build-arg "ANDROMEDA_VERSION=${andromeda_version}" \
  --build-arg "APP_SOURCE=." \
  --file "${repo_dir}/Dockerfile" \
  --tag "${image}" \
  --load \
  "${repo_dir}/examples/list-app"

printf 'Pushing %s\n' "${image}"
fly auth docker
docker push "${image}"

printf 'Deploying %s to %s\n' "${image}" "${app_name}"
fly deploy "${repo_dir}" \
  --app "${app_name}" \
  --config "${repo_dir}/fly.toml" \
  --image "${image}"
