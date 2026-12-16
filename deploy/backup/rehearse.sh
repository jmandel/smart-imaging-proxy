#!/usr/bin/env bash
# Local synthetic rehearsal. The fake kubectl executes the stdin snapshot here.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
work=$(mktemp -d)
export GNUPGHOME="$work/gpg" BACKUP_DIR="$work" KUBECONFIG="$work/none" DB_PATH="$work/live.sqlite"
unset PUBLIC_ORIGIN TRUSTED_ORIGINS
trap 'gpgconf --kill gpg-agent || true; rm -rf -- "$work"' EXIT
mkdir "$GNUPGHOME"
gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key 'Rehearsal <test@example.invalid>' rsa2048 encr 1d
RECIPIENT=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr"{print $10}')
export RECIPIENT
cat > "$work/kubectl" <<'LOCAL'
#!/bin/bash
set -eu
[[ "$*" == *" -- bun -" ]] || exit 9
exec bun -
LOCAL
chmod +x "$work/kubectl"
export PATH="$work:$PATH"
bun rehearse.mjs
