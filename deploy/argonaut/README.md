# imaging.argo.run

Production runs in the smart-imaging-sandbox namespace on DigitalOcean. The reference app uses its own 1 GiB volume for SQLite. The old smart-imaging deployment and smart-imaging-data volume remain available for rollback. The two stacks have independent registrations and private links.

Run from the repository root with the Argonaut kubeconfig.

```bash
cluster() {
  kubectl --kubeconfig "$HOME/.kube/configs/argonaut-cluster.yaml" --context argonaut-cluster -n smart-imaging-sandbox "$@"
}
cluster get deployments,ingress,pvc
```

## Build and deploy

Run `bun run check` and `bun run browser`. Build for linux/amd64 and publish a unique tag.

```bash
docker build --platform linux/amd64 -f deploy/Dockerfile -t smart-imaging-reference:local .
id=$(docker image inspect smart-imaging-reference:local --format '{{.Id}}' | cut -c8-19)
image=ghcr.io/jmandel/smart-imaging-proxy:reference-$id
docker tag smart-imaging-reference:local "$image"
docker push "$image"
```

Set the image digest in kustomization.yaml to the digest from the push. For approved outside services, add TRUSTED_ORIGINS to the app environment in reference.yaml with exact comma-separated HTTPS origins. By default the server makes no outbound calls to external token, introspection, discovery or archive services. Browser connections are configured separately in the client.

The single writer uses Recreate. Subsequent releases briefly interrupt service during pod replacement. Save the previous digest before updating. To undo a reference app release, restore its prior manifests and apply again.

```bash
cluster apply -k deploy/argonaut
cluster rollout status deployment/imaging-reference
cluster port-forward svc/imaging-reference 18888:80
```

From another shell check /app.js, /viewer.js, /llms.txt and /s/demo/info at http://127.0.0.1:18888. Expect four studies and public links under https://imaging.argo.run/s/demo.

## Switch between stacks

The route script checks for ready endpoints and updates both ingress backends. DNS, TLS and the launcher redirect stay in place. Run only the desired direction. Repeating it finishes a partial switch.

- To move to the reference stack, run `bash deploy/argonaut/route.sh switch` and verify with `bun scripts/browser.ts --hosted`.
- To restore the legacy stack, confirm smart-imaging is running, then run `bash deploy/argonaut/route.sh rollback`. Check the legacy homepage and /llms.txt over HTTPS.

Keep both volumes. Changes made on one stack remain there after switching.

## Organizer access

The deployment reads the optional Secret `imaging-reference-organizer` field `token`. Use a random 32-byte value encoded as hexadecimal. Store the private link outside this checkout with owner-only permissions. Use `https://imaging.argo.run/admin#key=<value>` to open the organizer dashboard. The page removes the fragment and authenticates subsequent API requests with a bearer header. The validated key stays in session storage across reloads. Sign out in each open dashboard tab to clear it. Organizers can inspect activity and registrations across sandboxes and manage shared connection publication.

Apply a replacement Secret from a private file or standard input to rotate the key. Restart the deployment so the new pod reads the replacement. To disable organizer access, remove the Secret and restart. During a release, changing the image already replaces the pod. Verify an unauthenticated GET of /api/admin/activity returns 401 when enabled or 404 when disabled.
