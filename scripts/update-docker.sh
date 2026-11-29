#!/usr/bin/env bash
# Atualiza o servidor Docker do Beat Productor: git pull → build da imagem → recria o container.
#
# Uso:  scripts/update-docker.sh [--name NOME] [--port PORTA]
#   --name   nome do container (e da imagem). Padrão: beatproductor
#   --port   porta do computador onde o app fica (http://<ip>:PORTA). Padrão: a mesma do container
#            atual, ou 7860 se ainda não existir nenhum.
#
# O container antigo só é removido depois que a imagem nova compila; se o build falhar, o servidor
# continua no ar com a versão anterior.
set -euo pipefail

NAME="beatproductor"
PORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="${2:?falta o nome depois de --name}"; shift 2 ;;
    --port) PORT="${2:?falta a porta depois de --port}"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Opção desconhecida: $1 (use --name, --port ou --help)" >&2; exit 1 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> Baixando a versão nova (git pull)"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "Aviso: há arquivos modificados neste servidor; o git pull pode recusar. Mudanças locais:" >&2
  git status --short --untracked-files=no >&2
fi
git pull --ff-only
echo "    versão: $(git log -1 --format='%h %s')"

echo "==> Gerando a imagem $NAME"
docker build -t "$NAME" .

# Porta: a escolhida, a do container atual, ou 7860.
if [ -z "$PORT" ]; then
  PORT="$(docker port "$NAME" 7860/tcp 2>/dev/null | head -n1 | sed 's/.*://')" || true
  PORT="${PORT:-7860}"
fi

echo "==> Recriando o container $NAME (porta $PORT)"
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --restart unless-stopped -p "$PORT:7860" "$NAME" >/dev/null

echo "==> Esperando o app responder"
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    echo "Pronto: http://127.0.0.1:$PORT (no navegador, recarregue a página)"
    exit 0
  fi
  sleep 1
done
echo "O app não respondeu em 30 s. Últimas linhas do log:" >&2
docker logs --tail 30 "$NAME" >&2
exit 1
