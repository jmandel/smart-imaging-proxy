#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${BACKUP_DIR:?Choose a private directory on the backup host}"
: "${KUBECONFIG:?Set an explicit kubeconfig path}"
: "${RECIPIENT:?Set the full fingerprint of the approved encryption key}"
[[ $RECIPIENT =~ ^[a-fA-F0-9]{40}$ || $RECIPIENT =~ ^[a-fA-F0-9]{64}$ ]] || exit 2

here=$(dirname "$0")
tmp=$(mktemp "$BACKUP_DIR/.partial-XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
out="$BACKUP_DIR/imaging-$(date -u +%Y%m%dT%H%M%SZ).sqlite.gpg"
kubectl --kubeconfig "$KUBECONFIG" --context argonaut-cluster -n smart-imaging-sandbox \
  exec -i deployment/imaging-reference -c app -- bun - < "$here/snapshot.mjs" |
  gpg --batch --no-options --trust-model always --recipient "$RECIPIENT" --encrypt > "$tmp"
# Atomic publication. Never replace an existing backup.
ln -- "$tmp" "$out"
printf 'Saved %s\n' "$out"
