#!/usr/bin/env bash
set -eu
cluster() {
  kubectl --kubeconfig "$HOME/.kube/configs/argonaut-cluster.yaml" --context argonaut-cluster -n smart-imaging-sandbox "$@"
}
case "$1" in
  switch) old=smart-imaging; new=imaging-reference ;;
  rollback) old=imaging-reference; new=smart-imaging ;;
  *) exit 2 ;;
esac
cluster rollout status deployment/"$new" --timeout=120s
test -n "$(cluster get endpointslices -l kubernetes.io/service-name="$new" -o jsonpath='{.items[*].endpoints[?(@.conditions.ready==true)].addresses}')"
path=/spec/rules/0/http/paths/0/backend/service/name
for ingress in smart-imaging launcher-redirect; do
  current=$(cluster get ingress "$ingress" -o jsonpath='{.spec.rules[0].http.paths[0].backend.service.name}')
  if [[ "$current" == "$new" ]]; then continue; fi
  cluster patch ingress "$ingress" --type=json -p="[
    {\"op\":\"test\",\"path\":\"$path\",\"value\":\"$old\"},
    {\"op\":\"replace\",\"path\":\"$path\",\"value\":\"$new\"}
  ]"
done
