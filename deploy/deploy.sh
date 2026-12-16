#!/bin/sh
# Deploy (or update) the analytics API on the home K3s server.
# Runs from the Mac; needs `ssh lenovo` and a local kubectl (used offline, to render the ConfigMap).
set -eu
cd "$(dirname "$0")/.."

remote_kubectl() { ssh lenovo sudo k3s kubectl "$@"; }

remote_kubectl apply -f - < deploy/k8s/analytics.yaml

# --dry-run=client never contacts a cluster; KUBECONFIG just keeps kubectl away from the Mac's default one.
KUBECONFIG="$HOME/.kube/lenovo.yaml" kubectl create configmap analytics-code --namespace analytics \
  --from-file=analytics-server.js=server/analytics-server.js \
  --from-file=analyticsStore.js=shared/analyticsStore.js \
  --dry-run=client -o yaml | remote_kubectl apply -f -

# subPath mounts don't pick up ConfigMap changes, so restart to load new code.
remote_kubectl -n analytics rollout restart deployment/analytics
remote_kubectl -n analytics rollout status deployment/analytics --timeout=180s
ssh lenovo curl -fsS http://127.0.0.1:4000/health
echo
