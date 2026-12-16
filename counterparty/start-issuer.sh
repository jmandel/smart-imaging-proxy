#!/bin/sh
set -eu
test -f .local/kc-signed/test.json || "${BUN:-bun}" counterparty/realm.ts
sudo docker run -d --name signed-keycloak -p 127.0.0.1:8092:8080 -v "$PWD/.local/kc-signed/imaging-realm.json:/opt/keycloak/data/import/imaging-realm.json:ro" quay.io/keycloak/keycloak@sha256:4883630ef9db14031cde3e60700c9a9a8eaf1b5c24db1589d6a2d43de38ba2a9 start-dev --import-realm --hostname=http://127.0.0.1:8093
