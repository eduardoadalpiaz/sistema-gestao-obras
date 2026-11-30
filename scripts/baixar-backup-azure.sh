#!/usr/bin/env bash
# Baixa do Azure Blob Storage o backup mais novo, para testar a restauração.
# Uso (na VM): AZURE_STORAGE_ACCOUNT=nome ./scripts/baixar-backup-azure.sh
# Opcionais: AZURE_BACKUP_CONTAINER (padrão "backups") e DEST (pasta, padrão backups/azure).
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/azure-blob.sh

DEST="${DEST:-backups/azure}"
umask 077
azure_prepara

# pede a lista de backups do container e fica com o nome mais novo
LISTA=$(azure_curl "https://$CONTA.blob.core.windows.net/$CONTAINER?restype=container&comp=list&prefix=obras-") || LISTA=""
ULTIMO=$(printf '%s' "$LISTA" | { grep -o '<Name>[^<]*</Name>' || true; } | sed 's/<[^>]*>//g' | sort | tail -n 1)
if [ -z "$ULTIMO" ]; then
  echo "ERRO: não há backups no container $CONTAINER." >&2
  exit 1
fi

mkdir -p "$DEST"
azure_curl -o "$DEST/$ULTIMO" "https://$CONTA.blob.core.windows.net/$CONTAINER/$ULTIMO"
echo "Backup baixado do Azure: $DEST/$ULTIMO"
echo "Para testar a restauração: ./scripts/restaurar-backup.sh $DEST/$ULTIMO"
