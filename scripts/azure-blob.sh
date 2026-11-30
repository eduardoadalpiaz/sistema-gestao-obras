#!/usr/bin/env bash
# Funções para falar com o Azure Blob Storage usando a identidade gerenciada da VM (sem chave nem senha).
# Não roda sozinho: é carregado pelos scripts enviar-backup-azure.sh e baixar-backup-azure.sh.

# lê a conta e o container das variáveis e pede o token à identidade da VM
azure_prepara() {
  CONTA="${AZURE_STORAGE_ACCOUNT:-}"
  CONTAINER="${AZURE_BACKUP_CONTAINER:-backups}"
  if [ -z "$CONTA" ]; then
    echo "ERRO: defina AZURE_STORAGE_ACCOUNT com o nome do Storage Account." >&2
    exit 1
  fi
  local resposta
  resposta=$(curl -fsS --max-time 10 -H "Metadata: true" \
    "http://169.254.169.254/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fstorage.azure.com%2F") || resposta=""
  TOKEN=$(printf '%s' "$resposta" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p')
  if [ -z "$TOKEN" ]; then
    echo "ERRO: não consegui o token da identidade gerenciada (rode na VM com a identidade ligada)." >&2
    exit 1
  fi
}

# chama o Blob Storage; o token vai pela entrada do curl para não aparecer na lista de processos
azure_curl() {
  printf 'header = "Authorization: Bearer %s"\n' "$TOKEN" |
    curl -fsS --max-time 120 -K - -H "x-ms-version: 2021-08-06" "$@"
}
