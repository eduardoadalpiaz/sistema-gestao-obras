// Cópia do backup no Azure Blob Storage: envio e download com a identidade gerenciada da VM.
// Os testes usam "docker" e "curl" de mentira (stubs), então não tocam em banco nem em rede.
const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const raiz = path.join(__dirname, "..", "..");
const script = (nome) => path.join(raiz, "scripts", nome);
const TOKEN = "TOKEN-SECRETO-123";

let tmp, bin, log, entrada;

// cria um comando falso que anota os argumentos recebidos e responde conforme STUB_MODE
function criarStub(nome, corpo) {
  const arquivo = path.join(bin, nome);
  fs.writeFileSync(arquivo, `#!/bin/sh\necho "${nome} $*" >> "$STUB_LOG"\n${corpo}\n`, { mode: 0o755 });
}

function rodar(nomeScript, args = [], extra = {}) {
  return spawnSync("bash", [script(nomeScript), ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, STUB_STDIN: entrada, ...extra },
  });
}

const anotado = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "");
const lido = () => (fs.existsSync(entrada) ? fs.readFileSync(entrada, "utf8") : "");
const COM_AZURE = { AZURE_STORAGE_ACCOUNT: "contateste" };

function novoBackup(nome = "obras-20260101-000000.sql.gz") {
  const arquivo = path.join(tmp, nome);
  fs.writeFileSync(arquivo, "conteudo");
  return arquivo;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "backup-azure-"));
  bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  log = path.join(tmp, "chamadas.log");
  entrada = path.join(tmp, "entrada.txt");
  criarStub("docker", `
case "$*" in
  *pg_dump*) echo "CREATE TABLE obras (id uuid);" ;;
  *) cat > /dev/null ;;
esac`);
  // curl falso: responde ao token da VM, à listagem do container e ao envio/download do arquivo
  criarStub("curl", `
cat >> "$STUB_STDIN" 2>/dev/null || true
url=""; saida=""; anterior=""
for a in "$@"; do
  [ "$anterior" = "-o" ] && saida="$a"
  anterior="$a"; url="$a"
done
case "$url" in
  *169.254.169.254*) echo '{"access_token":"${TOKEN}","expires_in":"3600"}' ;;
  *comp=list*)
    if [ "$STUB_MODE" = "vazio" ]; then echo "<EnumerationResults><Blobs></Blobs></EnumerationResults>"
    else echo "<EnumerationResults><Blobs><Blob><Name>obras-20260101-000000.sql.gz</Name></Blob><Blob><Name>obras-20260103-000000.sql.gz</Name></Blob><Blob><Name>obras-20260102-000000.sql.gz</Name></Blob></Blobs></EnumerationResults>"; fi ;;
  *)
    [ "$STUB_MODE" = "falha" ] && exit 22
    if [ -n "$saida" ]; then echo "conteudo-do-blob" > "$saida"; fi ;;
esac`);
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("enviar-backup-azure.sh", () => {
  it("envia o arquivo com PUT para o container, como blob de bloco", () => {
    const r = rodar("enviar-backup-azure.sh", [novoBackup()], COM_AZURE);
    assert.strictEqual(r.status, 0, r.stderr);
    const chamadas = anotado();
    assert.match(chamadas, /-X PUT/);
    assert.match(chamadas, /x-ms-blob-type: BlockBlob/);
    assert.match(chamadas, /https:\/\/contateste\.blob\.core\.windows\.net\/backups\/obras-20260101-000000\.sql\.gz/);
  });

  it("pede o token à identidade gerenciada da VM, sem chave nem senha", () => {
    rodar("enviar-backup-azure.sh", [novoBackup()], COM_AZURE);
    const chamadas = anotado();
    assert.match(chamadas, /169\.254\.169\.254/);
    assert.match(chamadas, /storage\.azure\.com/);
    assert.match(chamadas, /Metadata: true/);
  });

  it("manda o token no cabeçalho Authorization sem colocá-lo nos argumentos do comando", () => {
    rodar("enviar-backup-azure.sh", [novoBackup()], COM_AZURE);
    assert.match(lido(), new RegExp(`Authorization: Bearer ${TOKEN}`));
    assert.ok(!anotado().includes(TOKEN), "o token não pode aparecer na linha de comando");
  });

  it("o container pode ser trocado por AZURE_BACKUP_CONTAINER", () => {
    rodar("enviar-backup-azure.sh", [novoBackup()], { ...COM_AZURE, AZURE_BACKUP_CONTAINER: "outro" });
    assert.match(anotado(), /\.blob\.core\.windows\.net\/outro\/obras-/);
  });

  it("sem AZURE_STORAGE_ACCOUNT, sai com erro e não chama a rede", () => {
    const r = rodar("enviar-backup-azure.sh", [novoBackup()], { AZURE_STORAGE_ACCOUNT: "" });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /AZURE_STORAGE_ACCOUNT/);
    assert.ok(!anotado().includes("curl"));
  });

  it("sem argumento ou com arquivo inexistente, sai com erro", () => {
    assert.notStrictEqual(rodar("enviar-backup-azure.sh", [], COM_AZURE).status, 0);
    const r = rodar("enviar-backup-azure.sh", [path.join(tmp, "nao-existe.sql.gz")], COM_AZURE);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /ERRO/);
  });

  it("se o Azure recusar o envio, sai com erro explicando", () => {
    const r = rodar("enviar-backup-azure.sh", [novoBackup()], { ...COM_AZURE, STUB_MODE: "falha" });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /ERRO/);
  });

  it("não usa chave de conta nem assinatura de acesso (SAS)", () => {
    const fonte = ["enviar-backup-azure.sh", "baixar-backup-azure.sh", "azure-blob.sh"]
      .map((n) => fs.readFileSync(script(n), "utf8")).join("\n");
    assert.doesNotMatch(fonte, /AccountKey|SharedAccessSignature|sig=|--account-key/);
  });
});

describe("backup-banco.sh com Azure", () => {
  it("com AZURE_STORAGE_ACCOUNT, grava o backup local e envia o mesmo arquivo ao Azure", () => {
    const pasta = path.join(tmp, "b");
    const r = rodar("backup-banco.sh", [], { ...COM_AZURE, BACKUP_DIR: pasta });
    assert.strictEqual(r.status, 0, r.stderr);
    const arquivo = fs.readdirSync(pasta).find((f) => /^obras-\d{8}-\d{6}\.sql\.gz$/.test(f));
    assert.ok(arquivo, "o backup local precisa existir");
    assert.match(anotado(), new RegExp(`-X PUT.*backups/${arquivo.replace(/\./g, "\\.")}`));
  });

  it("sem AZURE_STORAGE_ACCOUNT, funciona como antes e não chama a rede", () => {
    const pasta = path.join(tmp, "b");
    const r = rodar("backup-banco.sh", [], { AZURE_STORAGE_ACCOUNT: "", BACKUP_DIR: pasta });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!anotado().includes("curl"));
  });

  it("se o envio falhar, mantém o backup local, ainda apaga os antigos e sai com erro", () => {
    const pasta = path.join(tmp, "b");
    fs.mkdirSync(pasta);
    for (const dia of ["20200101", "20200102", "20200103"]) {
      fs.writeFileSync(path.join(pasta, `obras-${dia}-000000.sql.gz`), "x");
    }
    const r = rodar("backup-banco.sh", [], { ...COM_AZURE, BACKUP_DIR: pasta, KEEP: "2", STUB_MODE: "falha" });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /Azure/);
    const sobrou = fs.readdirSync(pasta).filter((f) => f.endsWith(".sql.gz"));
    assert.strictEqual(sobrou.length, 2, "o backup novo fica e a limpeza dos antigos continua");
    assert.ok(!sobrou.includes("obras-20200101-000000.sql.gz"));
  });
});

describe("baixar-backup-azure.sh", () => {
  it("lista o container, escolhe o backup mais novo e baixa para a pasta de destino", () => {
    const dest = path.join(tmp, "baixados");
    const r = rodar("baixar-backup-azure.sh", [], { ...COM_AZURE, DEST: dest });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(anotado(), /comp=list/);
    assert.deepStrictEqual(fs.readdirSync(dest), ["obras-20260103-000000.sql.gz"]);
    assert.match(anotado(), /\/backups\/obras-20260103-000000\.sql\.gz/);
  });

  it("container sem backups é erro", () => {
    const r = rodar("baixar-backup-azure.sh", [], { ...COM_AZURE, DEST: path.join(tmp, "d"), STUB_MODE: "vazio" });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /ERRO/);
  });

  it("sem AZURE_STORAGE_ACCOUNT, sai com erro", () => {
    const r = rodar("baixar-backup-azure.sh", [], { AZURE_STORAGE_ACCOUNT: "", DEST: path.join(tmp, "d") });
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /AZURE_STORAGE_ACCOUNT/);
  });
});

describe("documentação do backup no Azure", () => {
  it("o README explica o envio, a variável da conta e o teste de restauração do Azure", () => {
    const readme = fs.readFileSync(path.join(raiz, "README.md"), "utf8");
    assert.match(readme, /AZURE_STORAGE_ACCOUNT/);
    assert.match(readme, /baixar-backup-azure\.sh/);
    assert.match(readme, /identidade gerenciada/);
  });
});
