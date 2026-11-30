#!/usr/bin/env bash
# Envia um backup (.sql.gz) para o Azure Blob Storage, usando a identidade gerenciada da VM.
# Uso (na VM): AZURE_STORAGE_ACCOUNT=nome ./scripts/enviar-backup-azure.sh backups/obras-AAAAMMDD-HHMMSS.sql.gz
# Opcional: AZURE_BACKUP_CONTAINER (padrão "backups").
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/azure-blob.sh

ARQUIVO="${1:-}"
if [ -z "$ARQUIVO" ]; then
  echo "Uso: $0 arquivo.sql.gz" >&2
  exit 2
fi
if [ ! -f "$ARQUIVO" ]; then
  echo "ERRO: arquivo não encontrado: $ARQUIVO" >&2
  exit 1
fi

azure_prepara
NOME="$(basename "$ARQUIVO")"

if ! azure_curl -X PUT -H "x-ms-blob-type: BlockBlob" --data-binary "@$ARQUIVO" \
  "https://$CONTA.blob.core.windows.net/$CONTAINER/$NOME" > /dev/null; then
  echo "ERRO: o envio ao Azure falhou; o backup local continua guardado." >&2
  exit 1
fi
echo "Backup enviado ao Azure: $CONTAINER/$NOME"
