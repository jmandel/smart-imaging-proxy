# SMART Imaging settings recovery

These templates are inactive. No scheduled backups or volume snapshots were visible in the application namespace during the original review. Provider coverage remains unknown. Confirm coverage with the DigitalOcean account owner, including volume inclusion, encryption, retention and restore access. Use this job on an independent backup host if needed.

## Rehearse locally

From the repository root, run `deploy/backup/rehearse.sh` with Bash, Bun, GnuPG and the project dependencies installed. It runs the app on loopback with temporary SQLite databases, a local stand-in for kubectl and a throwaway encryption key. It snapshots the running app, decrypts into a new database, checks integrity and activity exclusion, then starts a new process at the original origin. It verifies both private links, rejection of the earlier access token, fresh PKCE authorization with the original registration and a successful four-study search. It leaves the cluster untouched.

## Daily encrypted snapshots

1. Agree on a retention period and deletion procedure, an independent storage location, a recovery key custodian and an alert owner. No automatic deletion is configured. Archives contain service keys, configuration, registration records and test conditions. Restrict access accordingly. The copy excludes developer events and per-registration measurements. It preserves the coverage start and anonymous daily totals. Ordinary pod replacements retain activity on the original volume.
2. On a separate Linux host with kubectl, Bash, GnuPG and systemd, provision the dedicated `imaging-backup` account. Give it a private backup directory on storage supporting hard links, and a restricted kubeconfig for the Argonaut context. The job reads the deployment and pod list and uses pods/exec in the app container. This is privileged access. Protect the host and kubeconfig. Import only the verified public encryption key into the account's keyring. Keep the recovery private key separately.
3. Install `snapshot.mjs` and `backup.sh` under `/opt/imaging-backup/`, owned by root. Copy the service and timer into `/etc/systemd/system/`. Create root-readable `/etc/imaging-backup.env` with real values for these variables.

    BACKUP_DIR=/srv/imaging-backups
    KUBECONFIG=/etc/imaging-backup/kubeconfig
    RECIPIENT=FULL_VERIFIED_OPENPGP_FINGERPRINT

4. Run `systemctl daemon-reload` and `systemctl start imaging-backup.service`. Verify the resulting archive on the recovery host. Enable the 03:00 UTC schedule with `systemctl enable --now imaging-backup.timer` after the storage, retention and recovery arrangements are in place. Monitor failed units, free space and archive age exceeding 26 hours. A daily backup can lose up to a day of changes, longer after a failure.

SQLite VACUUM INTO takes a consistent live copy under the app container's private /tmp directory. Allow scratch space for the database and SQLite journaling. The job removes detailed activity from the copy, verifies integrity and streams bytes into GnuPG on the backup host. Only successful pipelines publish a dated archive. Check scratch space after interrupted jobs. Never copy a live SQLite file directly.

## Restore, migrate and roll back

On the isolated recovery host, use a new private directory and a trusted archive. Check the archive date and provenance. Decrypt with the recovery key and require an integrity result of `ok`.

    umask 077
    gpg --output settings.sqlite --decrypt "$ARCHIVE"
    bun -e 'import {Database} from "bun:sqlite"; const db=new Database("settings.sqlite",{readonly:true}); const result=db.query("PRAGMA integrity_check").get().integrity_check; console.log(result); if(result!=="ok") process.exit(1)'

Record the exact application image digest with each release. Before migration take a fresh encrypted backup. Test startup migrations against a restored copy in isolation with outbound integrations disabled, the same PUBLIC_ORIGIN and local routing. Check saved links, registration, fresh authorization and study search. Browser bookmarks and signing keys remain in the original browser profile. Pending authorizations and tokens require a new sign-in.

For actual recovery, stop the writer. Preserve the original volume. Load the verified database on a fresh volume at /data/settings.sqlite writable by UID 1000, without stale WAL or journal files. Start one replica with the matching image and origin. Verify before routing traffic. To roll back, stop that replica and switch back to the preserved volume and prior image together. Changes made after the recovery point need reconciliation, including any later revocations, before reopening access.
