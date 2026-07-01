/**
 * 🏛️ SISTEMA DE CLIPPING TRE-PR — MÓDULO GOOGLE APPS SCRIPT
 * ------------------------------------------------------------------
 * Versão: 5.0 — Arquitetura Híbrida (Apps Script + Google Colab)
 *
 * RESPONSABILIDADES DESTE MÓDULO:
 *  ✅ Coleta de metadados via RSS (Google News) e Gmail (Google Alerts)
 *  ✅ Coleta de feeds regionais
 *  ✅ Resolução de URLs reais ANTES de inserir na planilha
 *     (Google News usa redirects; este módulo os resolve e grava a URL final)
 *  ✅ Arquivamento no Wayback Machine (preservação de referência)
 *  ✅ Saneamento, deduplicação e manutenção da planilha
 *  ✅ Dashboard e log de execuções
 *
 * O QUE FOI REMOVIDO NESTA VERSÃO:
 *  ❌ salvarHTMLComMetadados — substituído por MHTML via Google Colab
 *  ❌ getPastaDestino — sem mais escrita de arquivos pelo Apps Script
 *  ❌ gerarNomeArquivo — geração de nome agora é feita pelo Colab
 *
 * FLUXO COMPLETO:
 *  1. Apps Script coleta metadados → insere na planilha com Processado="NÃO"
 *  2. Google Colab lê linhas com Processado="NÃO" → captura MHTML via Playwright
 *  3. Colab atualiza dc.identifier (Drive file ID), filename e Processado="SIM"
 *
 * COMPATIBILIDADE:
 *  ⚠️  Estrutura de colunas IDÊNTICA às versões anteriores.
 *      Dados já existentes NÃO são alterados.
 *      Linhas antigas com dc.identifier preenchido (HTML) são preservadas.
 */

// =================================================================================
// ⚙️ CONFIGURAÇÕES GERAIS
// =================================================================================

const CONFIG = {
  ABA_NOTICIAS: 'Noticias',
  ABA_FONTES:   'Fontes_Regionais',
  ABA_LOG:      'Log_Execucoes',

  TEMPO_LIMITE_EXECUCAO: 25 * 60 * 1000,
  INTERVALO_WAYBACK:     8000,
  MAX_RETRIES_WAYBACK:   2,

  // Máximo de redirects seguidos ao resolver a URL real de um link
  MAX_REDIRECTS_URL: 6,

  DATA_MINIMA_FILTRO: new Date("2026-01-01T00:00:00"),

  // ▼ Cole aqui a URL do seu notebook no Google Colab
  // Exemplo: 'https://colab.research.google.com/drive/1ABC...XYZ'
  COLAB_URL: 'https://colab.research.google.com/drive/1B97dfWOoA6L5fgZvaOvbSjaXoTLt99HO#scrollTo=ArAeyXQMopk1',
};

/**
 * Mapeamento fixo de colunas.
 * ⚠️  NÃO ALTERE A ORDEM — mantém compatibilidade com dados já existentes.
 *
 * dc.identifier → preenchido pelo Colab com o ID do arquivo no Drive
 * filename      → preenchido pelo Colab com o nome do arquivo .mhtml
 * Processado    → "NÃO" (aguardando Colab) | "SIM" (MHTML capturado) | "ERRO"
 */
const COLS = {
  DATE:        { idx: 0,  col: 1,  nome: 'dc.date'                },
  ACQUIRED:    { idx: 1,  col: 2,  nome: 'dc.date.acquired'       },
  TITLE:       { idx: 2,  col: 3,  nome: 'dc.title'               },
  PUBLISHER:   { idx: 3,  col: 4,  nome: 'dc.publisher'           },
  SOURCE:      { idx: 4,  col: 5,  nome: 'dc.source'              },
  DESCRIPTION: { idx: 5,  col: 6,  nome: 'dc.description'         },
  SUBJECT:     { idx: 6,  col: 7,  nome: 'dc.subject'             },
  FORMAT:      { idx: 7,  col: 8,  nome: 'dc.format'              },
  IDENTIFIER:  { idx: 8,  col: 9,  nome: 'dc.identifier'          },
  FILENAME:    { idx: 9,  col: 10, nome: 'filename'               },
  LANGUAGE:    { idx: 10, col: 11, nome: 'dc.language'            },
  RIGHTS:      { idx: 11, col: 12, nome: 'dc.rights'              },
  WAYBACK:     { idx: 12, col: 13, nome: 'dc.relation.isformatof' },
  PROCESSADO:  { idx: 13, col: 14, nome: 'Processado'             },
};

const NUM_COLUNAS = 14;

// =================================================================================
// 🏷️ CONFIGURAÇÃO GMAIL
// =================================================================================

const GMAIL_LABEL_NAME = 'googlealerts-processed';
const QUERY_GMAIL      = `from:googlealerts-noreply@google.com -label:${GMAIL_LABEL_NAME}`;

// =================================================================================
// 🚫 TERMOS PROIBIDOS (FILTRO GEOGRÁFICO)
// =================================================================================

const TERMOS_EXCLUSAO = [
  "Portugal", "Lisboa", "Algarve", "Açores", "Madeira", "Lusa", "Angola", "Moçambique",
  "Acre",       "Rio Branco",    "AC",
  "Alagoas",    "Maceió",        "AL",
  "Amapá",      "Macapá",        "AP",
  "Amazonas",   "Manaus",        "AM",
  "Bahia",      "Salvador",      "BA", "TRE-BA",
  "Ceará",      "Fortaleza",     "CE", "TRE-CE",
  "Distrito Federal", "Brasília","DF", "TRE-DF",
  "Espírito Santo",   "Vitória", "ES",
  "Goiás",      "Goiânia",       "GO",
  "Maranhão",   "São Luís",      "MA",
  "Mato Grosso do Sul", "Campo Grande", "MS", "TRE-MS",
  "Mato Grosso",        "Cuiabá",       "MT", "TRE-MT",
  "Minas Gerais", "Belo Horizonte", "MG", "TRE-MG",
  "Pará",       "Belém",         "PA",
  "Paraíba",    "João Pessoa",   "PB",
  "Pernambuco", "Recife",        "PE", "TRE-PE",
  "Piauí",      "Teresina",      "PI",
  "Rio de Janeiro",      "RJ", "TRE-RJ",
  "Rio Grande do Norte", "Natal",        "RN",
  "Rio Grande do Sul",   "Porto Alegre", "RS", "TRE-RS",
  "Rondônia",   "Porto Velho",   "RO",
  "Roraima",    "Boa Vista",     "RR",
  "Santa Catarina", "Florianópolis", "SC", "TRE-SC",
  "São Paulo",  "SP", "TRE-SP",
  "Sergipe",    "Aracaju",       "SE",
  "Tocantins",  "Palmas",        "TO",
];

// =================================================================================
// 🔍 TERMOS DE BUSCA GOOGLE NEWS
// =================================================================================

const TERMOS_BUSCA_GOOGLE = [
  '("TRE-PR" OR "Tribunal Regional Eleitoral do Paraná" OR "Justiça Eleitoral do Paraná") -"intenção de voto"',
  'eleições AND ("alistamento" OR "registro de candidatura" OR "propaganda eleitoral" OR "votação" OR "apuração" OR "julgamento")',
];

/**
 * Termos que comprovam relação direta com a Justiça Eleitoral do Paraná.
 * Usado como FILTRO POSITIVO (whitelist) — uma notícia só é aceita se
 * mencionar pelo menos um destes termos, além de não conter nenhum termo
 * de TERMOS_EXCLUSAO.
 *
 * ⚠️ Isso é essencial para TERMOS_BUSCA_GOOGLE[1] ("eleições AND ..."),
 * que é uma busca ampla e retorna notícias eleitorais de qualquer estado
 * do Brasil. Sem este filtro positivo, a única barreira era a lista negra
 * (TERMOS_EXCLUSAO) — e qualquer notícia eleitoral genérica que não citasse
 * outro estado explicitamente acabava entrando na planilha.
 */
const FILTRO_REGIONAL_OBRIGATORIAS = [
  "TRE-PR", "Tribunal Regional Eleitoral", "Justiça Eleitoral",
  "Eleições 2026", "Urna Eletrônica", "Biometria",
  "Título de Eleitor", "Mesário", "Juiz Eleitoral", "Zona Eleitoral",
  "Paraná", "Curitiba",
];

// =================================================================================
// 0️⃣ MENU
// =================================================================================

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🏛️ Clipping TRE-PR')
    .addItem('🟢 Painel MHTML — Abrir Colab',      'abrirPainelColab')   // ← NOVO
    .addSeparator()
    .addItem('▶️ Coletar Google News (RSS)',        'coletarGoogleNews')
    .addItem('▶️ Coletar do Gmail',                 'coletarAlertasGmail')
    .addItem('▶️ Coletar Feeds Regionais',          'coletarFeedsRegionais')
    .addItem('▶️ Arquivar no Wayback (Pendentes)',  'processarFilaPendencias')
    .addSeparator()
    .addItem('🔁 Reprocessar Falhas Wayback',       'reprocessarFalhasWayback')
    .addItem('🔎 Saneamento de Links',              'saneamentoDeLinks')
    .addItem('🗑️ Limpar Progresso Saneamento',      'limparProgressoSaneamento')
    .addSeparator()
    .addItem('🧹 Remover Duplicatas',               'removerDuplicatasDaPlanilha')
    .addItem('🗑️ Sincronizar Drive (MHTML)',        'sincronizarDriveComPlanilha')
    .addItem('📊 Criar/Atualizar Dashboard',        'criarOuAtualizarDashboard')
    .addToUi();
}

// =================================================================================
// 🟢 PAINEL COLAB — SIDEBAR DE CONTROLE MHTML
// =================================================================================

/**
 * Abre o painel lateral de controle do Google Colab.
 *
 * Por que sidebar e não execução direta:
 *  O Google Colab não possui API pública para ser acionado remotamente.
 *  A integração real e confiável é abrir o notebook num novo aba com um clique,
 *  já autenticado na mesma conta Google que o usuário usa na planilha.
 *
 * O painel oferece:
 *  - Resumo em tempo real: pendentes / capturados / erros
 *  - Botão que abre o Colab diretamente (nova aba)
 *  - Botão para marcar linhas de erro para reprocessar (volta Processado→NÃO)
 *  - Atualização de status sem fechar o painel
 */
function abrirPainelColab() {
  const html = HtmlService
    .createHtmlOutput(construirHtmlPainel())
    .setTitle('🟢 Colab — Captura MHTML')
    .setWidth(320);

  SpreadsheetApp.getUi().showSidebar(html);
}

/**
 * Retorna os dados de status da planilha para o painel.
 * Chamado via google.script.run pelo JavaScript do painel.
 */
function getStatusColab() {
  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet()
      .getSheetByName(CONFIG.ABA_NOTICIAS);

    if (!sheet || sheet.getLastRow() < 2) {
      return { total: 0, pendente: 0, capturado: 0, erro: 0, colabUrl: CONFIG.COLAB_URL };
    }

    const dados = sheet.getRange(2, COLS.PROCESSADO.col, sheet.getLastRow() - 1, 1).getValues();

    let pendente = 0, capturado = 0, erro = 0;
    dados.forEach(([val]) => {
      const v = (val || '').toString().trim().toUpperCase();
      if      (v === 'NÃO')              pendente++;
      else if (v === 'SIM')              capturado++;
      else if (v.startsWith('ERRO'))     erro++;
    });

    return {
      total:     dados.length,
      pendente,
      capturado,
      erro,
      colabUrl:  CONFIG.COLAB_URL,
    };
  } catch (e) {
    return { erro_sistema: e.message };
  }
}

/**
 * Marca todas as linhas com Processado=ERRO* de volta para NÃO,
 * para que o Colab as reprocesse na próxima execução.
 * Chamado via google.script.run pelo painel.
 */
function marcarErrosParaReprocessar() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet()
    .getSheetByName(CONFIG.ABA_NOTICIAS);
  if (!sheet || sheet.getLastRow() < 2) return { reprocessados: 0 };

  const dados = sheet.getRange(2, 1, sheet.getLastRow() - 1, NUM_COLUNAS).getValues();
  let count = 0;

  for (let i = 0; i < dados.length; i++) {
    const val = (dados[i][COLS.PROCESSADO.idx] || '').toString().trim().toUpperCase();
    if (val.startsWith('ERRO')) {
      sheet.getRange(i + 2, COLS.PROCESSADO.col).setValue('NÃO');
      count++;
    }
  }

  return { reprocessados: count };
}

/** Constrói o HTML do painel lateral. */
function construirHtmlPainel() {
  const colabUrl = CONFIG.COLAB_URL;
  const urlValida = colabUrl && colabUrl !== 'COLE_AQUI_A_URL_DO_COLAB';

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    font-family: 'Google Sans', Arial, sans-serif;
    font-size: 13px;
    color: #202124;
    background: #f8f9fa;
    padding: 0;
  }

  /* Cabeçalho */
  .header {
    background: #0c4b33;
    color: #fff;
    padding: 14px 16px 12px;
    border-bottom: 3px solid #1a7a50;
  }
  .header h1 { font-size: 15px; font-weight: 600; margin-bottom: 2px; }
  .header p  { font-size: 11px; opacity: .75; }

  /* Cards de status */
  .cards {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    padding: 12px;
  }
  .card {
    background: #fff;
    border-radius: 8px;
    padding: 10px 12px;
    border: 1px solid #e0e0e0;
    text-align: center;
    box-shadow: 0 1px 3px rgba(0,0,0,.08);
  }
  .card .num {
    font-size: 26px;
    font-weight: 700;
    line-height: 1.1;
  }
  .card .lbl { font-size: 10px; color: #666; margin-top: 2px; text-transform: uppercase; letter-spacing: .4px; }
  .card.total   .num { color: #1a73e8; }
  .card.pendente .num { color: #e37400; }
  .card.ok      .num { color: #1e8e3e; }
  .card.erro    .num { color: #d93025; }

  .card-full {
    background: #fff;
    border-radius: 8px;
    padding: 10px 12px;
    border: 1px solid #e0e0e0;
    margin: 0 12px 8px;
    text-align: center;
    box-shadow: 0 1px 3px rgba(0,0,0,.08);
  }
  .progress-bar {
    width: 100%;
    height: 8px;
    background: #e0e0e0;
    border-radius: 4px;
    overflow: hidden;
    margin: 8px 0 4px;
  }
  .progress-fill {
    height: 100%;
    background: #1e8e3e;
    border-radius: 4px;
    transition: width .4s ease;
  }
  .progress-lbl { font-size: 11px; color: #888; }

  /* Seção Colab */
  .section {
    background: #fff;
    border: 1px solid #e0e0e0;
    border-radius: 8px;
    margin: 0 12px 10px;
    overflow: hidden;
  }
  .section-title {
    background: #f1f3f4;
    padding: 8px 12px;
    font-size: 11px;
    font-weight: 600;
    color: #444;
    text-transform: uppercase;
    letter-spacing: .5px;
    border-bottom: 1px solid #e0e0e0;
  }
  .section-body { padding: 10px 12px; }

  /* Botões */
  .btn {
    display: block;
    width: 100%;
    padding: 9px 12px;
    border: none;
    border-radius: 6px;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    text-align: center;
    text-decoration: none;
    transition: opacity .15s, transform .1s;
    margin-bottom: 7px;
  }
  .btn:last-child { margin-bottom: 0; }
  .btn:active { transform: scale(.98); }
  .btn:disabled { opacity: .5; cursor: not-allowed; }

  .btn-colab {
    background: #f57c00;
    color: #fff;
    font-size: 14px;
    padding: 11px 12px;
  }
  .btn-colab:hover { opacity: .9; }

  .btn-aviso {
    background: #fce8e6;
    color: #d93025;
    border: 1px solid #f5c6c2;
  }
  .btn-aviso:hover { background: #fad2cf; }
  .btn-aviso:disabled { opacity: .4; }

  .btn-atualizar {
    background: #e8f0fe;
    color: #1a73e8;
    border: 1px solid #c5d8fc;
  }
  .btn-atualizar:hover { background: #d2e3fc; }

  /* URL do Colab */
  .colab-url {
    font-size: 10px;
    color: #888;
    word-break: break-all;
    padding: 6px 8px;
    background: #f8f9fa;
    border-radius: 4px;
    border: 1px solid #e0e0e0;
    margin-bottom: 8px;
    font-family: monospace;
  }
  .colab-url.nao-configurada { color: #d93025; background: #fce8e6; border-color: #f5c6c2; }

  /* Toast de feedback */
  .toast {
    position: fixed;
    bottom: 12px;
    left: 12px;
    right: 12px;
    background: #323232;
    color: #fff;
    padding: 8px 12px;
    border-radius: 6px;
    font-size: 12px;
    display: none;
    z-index: 999;
    text-align: center;
  }
  .toast.show { display: block; }

  .atualizado-em {
    text-align: center;
    font-size: 10px;
    color: #aaa;
    padding: 0 12px 10px;
  }

  .spinner {
    display: inline-block;
    width: 14px; height: 14px;
    border: 2px solid #ccc;
    border-top-color: #1a73e8;
    border-radius: 50%;
    animation: spin .7s linear infinite;
    vertical-align: middle;
    margin-right: 5px;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>

<div class="header">
  <h1>🟢 Captura MHTML — Colab</h1>
  <p>Monitoramento e acesso ao notebook de preservação</p>
</div>

<!-- Cards de status -->
<div class="cards" id="cards">
  <div class="card total">
    <div class="num" id="n-total">—</div>
    <div class="lbl">Total</div>
  </div>
  <div class="card pendente">
    <div class="num" id="n-pendente">—</div>
    <div class="lbl">Pendentes</div>
  </div>
  <div class="card ok">
    <div class="num" id="n-ok">—</div>
    <div class="lbl">Capturados</div>
  </div>
  <div class="card erro">
    <div class="num" id="n-erro">—</div>
    <div class="lbl">Com Erro</div>
  </div>
</div>

<!-- Barra de progresso -->
<div class="card-full">
  <div class="progress-bar">
    <div class="progress-fill" id="progress" style="width:0%"></div>
  </div>
  <div class="progress-lbl" id="progress-lbl">Carregando...</div>
</div>

<!-- Ações do Colab -->
<div class="section">
  <div class="section-title">📓 Google Colab</div>
  <div class="section-body">

    <div class="colab-url ${urlValida ? '' : 'nao-configurada'}" id="colab-url-display">
      ${urlValida
        ? colabUrl
        : '⚠️ URL não configurada — edite CONFIG.COLAB_URL no Apps Script'}
    </div>

    <a id="btn-abrir" class="btn btn-colab"
       href="${urlValida ? colabUrl : '#'}"
       target="${urlValida ? '_blank' : '_self'}"
       onclick="${urlValida ? '' : 'return false;'}"
       ${urlValida ? '' : 'disabled'}>
      ▶️ Abrir notebook no Colab
    </a>

    <button class="btn btn-aviso" id="btn-erro"
            onclick="marcarErros()" disabled>
      🔄 Marcar erros para reprocessar
    </button>

  </div>
</div>

<!-- Instruções rápidas -->
<div class="section">
  <div class="section-title">📋 Como usar</div>
  <div class="section-body" style="font-size:12px; line-height:1.6; color:#444;">
    <ol style="padding-left:16px; margin:0;">
      <li>Colete notícias pelo menu acima</li>
      <li>Clique <strong>Abrir notebook no Colab</strong></li>
      <li>No Colab: <em>Runtime → Run all</em></li>
      <li>O Colab atualiza esta planilha automaticamente</li>
      <li>Use <strong>Atualizar status</strong> para ver o progresso</li>
    </ol>
  </div>
</div>

<!-- Atualizar -->
<button class="btn btn-atualizar" onclick="atualizarStatus()"
        style="margin: 0 12px 12px; width: calc(100% - 24px);">
  ↻ Atualizar status
</button>

<div class="atualizado-em" id="atualizado-em"></div>

<div class="toast" id="toast"></div>

<script>
  function mostrarToast(msg, cor) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.style.background = cor || '#323232';
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3000);
  }

  function atualizarStatus() {
    const btn = document.querySelector('.btn-atualizar');
    btn.innerHTML = '<span class="spinner"></span> Atualizando...';
    btn.disabled  = true;

    google.script.run
      .withSuccessHandler(function(data) {
        btn.innerHTML = '↻ Atualizar status';
        btn.disabled  = false;

        if (data.erro_sistema) {
          mostrarToast('Erro: ' + data.erro_sistema, '#d93025');
          return;
        }

        document.getElementById('n-total').textContent   = data.total    || 0;
        document.getElementById('n-pendente').textContent = data.pendente || 0;
        document.getElementById('n-ok').textContent      = data.capturado || 0;
        document.getElementById('n-erro').textContent    = data.erro     || 0;

        const pct = data.total > 0
          ? Math.round((data.capturado / data.total) * 100)
          : 0;
        document.getElementById('progress').style.width = pct + '%';
        document.getElementById('progress-lbl').textContent =
          pct + '% concluído (' + (data.capturado || 0) + ' de ' + (data.total || 0) + ')';

        // Habilita botão de reprocessar erros só se houver erros
        document.getElementById('btn-erro').disabled = !(data.erro > 0);

        const agora = new Date().toLocaleTimeString('pt-BR');
        document.getElementById('atualizado-em').textContent = 'Última atualização: ' + agora;
      })
      .withFailureHandler(function(err) {
        btn.innerHTML = '↻ Atualizar status';
        btn.disabled  = false;
        mostrarToast('Falha ao carregar: ' + err.message, '#d93025');
      })
      .getStatusColab();
  }

  function marcarErros() {
    const btn = document.getElementById('btn-erro');
    btn.textContent = 'Marcando...';
    btn.disabled    = true;

    google.script.run
      .withSuccessHandler(function(res) {
        mostrarToast(
          res.reprocessados + ' linha(s) marcadas como NÃO → prontas para o Colab!',
          '#1e8e3e'
        );
        setTimeout(atualizarStatus, 800);
      })
      .withFailureHandler(function(err) {
        btn.textContent = '🔄 Marcar erros para reprocessar';
        btn.disabled    = false;
        mostrarToast('Erro: ' + err.message, '#d93025');
      })
      .marcarErrosParaReprocessar();
  }

  // Carrega o status automaticamente ao abrir o painel
  atualizarStatus();
</script>
</body>
</html>`;
}

/**
 * Verifica se o texto (título + descrição + fonte) contém pelo menos um
 * termo de FILTRO_REGIONAL_OBRIGATORIAS, comprovando relação direta com a
 * Justiça Eleitoral do Paraná.
 *
 * Usado como filtro POSITIVO (whitelist), complementar ao filtro negativo
 * de contemTermoProibido(). É essencial para TERMOS_BUSCA_GOOGLE[1], que é
 * uma busca ampla por "eleições" em geral e retorna notícias eleitorais de
 * qualquer estado do Brasil — sem esta checagem, a única barreira era a
 * lista negra (TERMOS_EXCLUSAO), e qualquer notícia eleitoral genérica que
 * não citasse outro estado explicitamente acabava entrando na planilha.
 */
function ehRelevanteRegional(texto) {
  if (!texto) return false;
  const tl = texto.toLowerCase();
  return FILTRO_REGIONAL_OBRIGATORIAS.some(k => tl.includes(k.toLowerCase()));
}

/**
 * Executa um fetch sem seguir redirects, retornando null em caso de exceção
 * (em vez de propagar o erro). Usado por resolverUrlFinal() para tentar HEAD
 * e, se necessário, cair para GET.
 */
function _fetchSemRedirect(url, metodo) {
  try {
    return UrlFetchApp.fetch(url, {
      method:             metodo,
      followRedirects:    false,
      muteHttpExceptions: true,
    });
  } catch (e) {
    Logger.log(`⚠️ [resolverUrl] Falha (${metodo}) em ${url.substring(0, 80)}: ${e.message}`);
    return null;
  }
}

/**
 * Resolve a URL final de um link, seguindo redirects HTTP manualmente.
 *
 * Por que é necessário:
 *  - Links do Google News RSS têm o formato:
 *      https://news.google.com/rss/articles/CBMi...?oc=5
 *    Esses links redirecionam (302) para a URL real do veículo.
 *  - Links google.com/url?url=... também precisam ser decodificados.
 *  - O Apps Script não expõe a URL final após followRedirects:true.
 *
 * Estratégia HEAD → GET:
 *  - Tenta primeiro HEAD (mais leve). Se a requisição falhar (exceção) OU
 *    retornar um código de erro (>=400 e não for redirect), tenta de novo
 *    com GET antes de desistir — muitos sites (atrás de CDN/anti-bot)
 *    recusam HEAD com 403/405 mas respondem normalmente a GET. Sem esse
 *    fallback, a resolução parava prematuramente e a planilha ficava com
 *    a URL intermediária do Google em vez da notícia real.
 *
 * Lógica de parada segura contra loops:
 *  - Se estamos em um domínio Google e o redirect ainda aponta para Google,
 *    continuamos seguindo — pode ser uma cadeia intermediária antes do destino.
 *  - Só paramos de seguir para o Google se já saímos do Google em algum passo,
 *    evitando loops de volta (ex.: login/accounts.google.com).
 */
function resolverUrlFinal(urlBruta) {
  if (!urlBruta) return "";

  // Etapa 1: decodifica parâmetros de redirect embutidos na própria URL
  // (trata &amp;, extrai ?url=, tenta base64 de /articles/)
  let url = decodificarLinkGoogle(urlBruta);
  if (!url || !url.startsWith('http')) return urlBruta;

  // Etapa 2: segue a cadeia de redirects HTTP
  let estavaNoDomínioGoogle = _ehDominioGoogle(url);

  for (let i = 0; i < CONFIG.MAX_REDIRECTS_URL; i++) {
    let response = _fetchSemRedirect(url, 'head');

    // HEAD falhou (exceção) ou voltou erro que não é redirect — tenta GET
    if (!response || (response.getResponseCode() >= 400 && response.getResponseCode() < 500)) {
      const respGet = _fetchSemRedirect(url, 'get');
      if (respGet) response = respGet;
    }

    if (!response) break; // Falha definitiva em ambos os métodos

    const code = response.getResponseCode();
    if (code < 300 || code >= 400) break; // Não é redirect — chegamos ao destino

    const headers  = response.getAllHeaders();
    const location = headers['Location'] || headers['location'];
    if (!location) break;

    const proxima = location.startsWith('http')
      ? location
      : url.split('/').slice(0, 3).join('/') + location;

    const proximaEGoogle = _ehDominioGoogle(proxima);

    // Se já saímos do Google e o redirect tenta nos trazer de volta
    // (ex.: paywall→login do Google), paramos aqui.
    if (!estavaNoDomínioGoogle && proximaEGoogle) {
      Logger.log(`⚠️ [resolverUrl] Redirect de volta ao Google ignorado: ${proxima.substring(0, 80)}`);
      break;
    }

    Logger.log(`🔀 [resolverUrl] ${url.substring(0, 70)} → ${proxima.substring(0, 70)}`);
    url = proxima;

    // Atualiza flag: se saímos do Google, marcamos para detectar loops de retorno
    if (estavaNoDomínioGoogle && !proximaEGoogle) {
      estavaNoDomínioGoogle = false;
    }
  }

  return url;
}

/** Retorna true se a URL pertence a um domínio do Google. */
function _ehDominioGoogle(url) {
  return /google\.com|googleapis\.com|gstatic\.com|googleusercontent\.com/i.test(url);
}

// =================================================================================
// 📧 MÓDULO GMAIL
// =================================================================================

function coletarAlertasGmail() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução já em andamento.", "Aviso", 6);
    return;
  }

  const ss    = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const ui    = SpreadsheetApp.getUi();
  const stats = iniciarLog("Gmail");

  try {
    ss.toast("🔍 Acessando Gmail...", "Gmail", 5);
    garantirCabecalho(sheet);
    const cache = getDadosExistentes(sheet);

    let label = GmailApp.getUserLabelByName(GMAIL_LABEL_NAME);
    if (!label) label = GmailApp.createLabel(GMAIL_LABEL_NAME);

    const threads = GmailApp.search(QUERY_GMAIL, 0, 50);

    if (threads.length === 0) {
      ui.alert("📭 Nenhum resultado",
        `Nenhum e-mail novo de Google Alerts sem a etiqueta '${GMAIL_LABEL_NAME}'.`,
        ui.ButtonSet.OK);
      finalizarLog(stats, 0, 0, "Nenhum e-mail");
      return;
    }

    const linhasParaInserir = [];
    let totalThreads = 0;

    threads.forEach(thread => {
      thread.getMessages().forEach(message => {
        if (message.getDate() < CONFIG.DATA_MINIMA_FILTRO) return;
        const body = message.getBody();
        if (!ehEmailRelevante(body)) return;
        const novas = extrairLinksDoHtmlGmail(body, message.getDate(), cache, ss);
        linhasParaInserir.push(...novas);
        stats.processados++;
      });
      thread.addLabel(label);
      totalThreads++;
    });

    if (linhasParaInserir.length > 0) {
      escreverLinhasEmLote(sheet, linhasParaInserir);
    }

    finalizarLog(stats, totalThreads, linhasParaInserir.length, "OK");
    ui.alert("✅ Concluído",
      `${totalThreads} e-mail(s) lido(s).\n${linhasParaInserir.length} notícia(s) extraída(s) com URLs resolvidas.`,
      ui.ButtonSet.OK);

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    ui.alert("❌ Erro no módulo Gmail", e.message, ui.ButtonSet.OK);
  } finally {
    lock.releaseLock();
  }
}

function ehEmailRelevante(htmlBody) {
  const termos = ["TRE-PR", "Tribunal Regional", "Justiça Eleitoral", "Eleições", "Paraná", "eleitoral"];
  return termos.some(t => htmlBody.includes(t));
}

/**
 * Extrai links de e-mail HTML do Google Alerts.
 * Resolve a URL real de cada link antes de inserir.
 */
function extrairLinksDoHtmlGmail(html, dataPub, cache, ss) {
  const regex  = /<a[^>]+href="(https:\/\/www\.google\.com\/url\?[^"]+)"[^>]*>(.*?)<\/a>/gis;
  const linhas = [];
  let match;

  while ((match = regex.exec(html)) !== null) {
    const rawLink  = match[1];
    const rawTitle = match[2];
    const titulo   = rawTitle.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

    if (titulo.length < 5) continue;
    if (/ver este alerta|editar este alerta|google alerts|cancelar inscrição|sinalizar como/i.test(titulo)) continue;

    // Resolve a URL real (segue redirects do Google)
    ss.toast(`Resolvendo URL: ${titulo.substring(0, 40)}...`, "Gmail", 4);
    const linkReal = resolverUrlFinal(rawLink);

    if (!linkReal || !linkReal.startsWith('http')) continue;
    if (cache.urls.has(linkReal) || cache.titulos.has(normalizarTexto(titulo))) continue;
    if (contemTermoProibido(`${titulo} ${linkReal}`)) continue;

    linhas.push(montarLinha(dataPub, new Date(), titulo, "Google Alerts (Email)", linkReal, "Extraído via Gmail"));

    cache.urls.add(linkReal);
    cache.titulos.add(normalizarTexto(titulo));
    Logger.log(`📧 [Gmail] ${titulo} → ${linkReal}`);

    // Respeita rate limit entre chamadas de resolução de URL
    Utilities.sleep(500);
  }

  return linhas;
}

// =================================================================================
// 1️⃣ FEEDS REGIONAIS
// =================================================================================

function coletarFeedsRegionais() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução em andamento.", "Aviso", 6);
    return;
  }

  const ss         = SpreadsheetApp.getActiveSpreadsheet();
  const abaFontes  = ss.getSheetByName(CONFIG.ABA_FONTES);
  const abaDestino = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const stats      = iniciarLog("Feeds Regionais");

  try {
    if (!abaFontes || !abaDestino) throw new Error("Aba 'Fontes_Regionais' ou 'Noticias' não encontrada.");
    if (abaFontes.getLastRow() < 2) {
      ss.toast("Nenhuma fonte cadastrada.", "Aviso", 5);
      return;
    }

    garantirCabecalho(abaDestino);
    ss.toast("Lendo jornais regionais...", "Coleta", 3);

    const fontes = abaFontes.getRange(2, 1, abaFontes.getLastRow() - 1, 2).getValues();
    const cache  = getDadosExistentes(abaDestino);
    const linhasParaInserir = [];

    fontes.forEach(fonte => {
      const nomeSite = fonte[0] ? fonte[0].toString() : "";
      const urlRss   = fonte[1] ? fonte[1].toString() : "";
      if (!nomeSite || !urlRss) return;

      try {
        const novas = fetchRSSRegional(urlRss, nomeSite, cache);
        linhasParaInserir.push(...novas);
        novas.forEach(l => {
          cache.urls.add(l[COLS.SOURCE.idx].toString());
          cache.titulos.add(normalizarTexto(l[COLS.TITLE.idx]));
        });
      } catch (e) {
        Logger.log(`⚠️ Erro ao ler ${nomeSite}: ${e.message}`);
      }
    });

    if (linhasParaInserir.length > 0) escreverLinhasEmLote(abaDestino, linhasParaInserir);

    finalizarLog(stats, fontes.length, linhasParaInserir.length, "OK");
    ss.toast(`${linhasParaInserir.length} notícia(s) regional(is) adicionada(s).`, "Concluído", 6);

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    Logger.log(`❌ [Regionais] ${e.message}`);
  } finally {
    lock.releaseLock();
  }
}

function fetchRSSRegional(rssUrl, nomeFonte, cache) {
  const output = [];
  const resp   = UrlFetchApp.fetch(rssUrl.trim(), { muteHttpExceptions: true, followRedirects: true });
  const root   = XmlService.parse(resp.getContentText()).getRootElement();
  const channel = root.getChild('channel') || root;

  channel.getChildren('item').forEach(item => {
    const link      = item.getChildText('link') || "";
    const titulo    = item.getChildText('title') || "";
    const descricao = item.getChildText('description') || "";

    if (!link) return;
    if (cache.urls.has(link) || cache.titulos.has(normalizarTexto(titulo))) return;

    const dataPub = formatarDataRSS(item.getChildText('pubDate'));
    if (dataPub < CONFIG.DATA_MINIMA_FILTRO) return;

    const texto = `${titulo} ${descricao} ${nomeFonte}`;
    if (contemTermoProibido(texto)) return;
    if (!ehRelevanteRegional(texto)) return;

    // Feeds regionais geralmente já têm a URL real — não precisa de resolução de redirect
    // mas aplicamos decodificarLinkGoogle por segurança caso o feed passe por Google
    const linkFinal = decodificarLinkGoogle(link);

    output.push(montarLinha(
      dataPub, new Date(), titulo, nomeFonte, linkFinal,
      descricao.replace(/<[^>]+>/g, '').substring(0, 1000)
    ));
  });

  return output;
}

// =================================================================================
// 2️⃣ GOOGLE NEWS (RSS)
// =================================================================================

function coletarGoogleNews() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução em andamento.", "Aviso", 6);
    return;
  }

  const ss          = SpreadsheetApp.getActiveSpreadsheet();
  const sheet       = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const stats       = iniciarLog("Google News RSS");
  const tempoInicio = Date.now();

  try {
    garantirCabecalho(sheet);
    ss.toast("Buscando no Google News...", "Coleta", 3);
    const cache = getDadosExistentes(sheet);
    const linhasParaInserir = [];

    TERMOS_BUSCA_GOOGLE.forEach(termo => {
      if (excedeuTempo(tempoInicio)) return;

      const urlFeed = `https://news.google.com/rss/search?q=${encodeURIComponent(termo)}&hl=pt-BR&gl=BR&ceid=BR:pt-419`;

      try {
        const resp  = UrlFetchApp.fetch(urlFeed, { muteHttpExceptions: true, followRedirects: true });
        const items = XmlService.parse(resp.getContentText())
          .getRootElement().getChild('channel').getChildren('item');

        items.forEach(item => {
          if (excedeuTempo(tempoInicio)) return;

          const dataPub = formatarDataRSS(item.getChildText('pubDate'));
          if (dataPub < CONFIG.DATA_MINIMA_FILTRO) return;

          const titulo     = item.getChildText('title') || "";
          const desc       = item.getChildText('description') || "";
          const sourceEl   = item.getChild('source');
          const source     = sourceEl ? sourceEl.getText() : 'Google News';
          const linkGoogle = item.getChildText('link') || "";

          if (contemTermoProibido(`${titulo} ${desc} ${source}`)) return;

          // ✅ Filtro de relevância regional (whitelist): TERMOS_BUSCA_GOOGLE[1]
          // ("eleições AND ...") é uma busca ampla, sem recorte de Paraná/TRE-PR
          // embutido na query — sem esta checagem, notícias eleitorais de
          // qualquer estado do Brasil eram inseridas na planilha, bastando não
          // conter nenhum termo da lista negra (TERMOS_EXCLUSAO). Verificamos
          // aqui, antes de resolver a URL e arquivar no Wayback, para não
          // desperdiçar chamadas com itens que serão descartados de qualquer forma.
          if (!ehRelevanteRegional(`${titulo} ${desc} ${source}`)) return;

          // ✅ Resolve a URL real antes de qualquer verificação de cache ou inserção.
          // resolverUrlFinal() decodifica o redirect do Google E segue os redirects HTTP.
          ss.toast(`Resolvendo: ${titulo.substring(0, 40)}...`, "Google News", 4);
          const linkFinal = resolverUrlFinal(linkGoogle);

          if (!linkFinal || !linkFinal.startsWith('http')) return;

          // Verifica duplicatas tanto pelo link original do Google quanto pelo final
          if (cache.urls.has(linkGoogle) || cache.urls.has(linkFinal) ||
              cache.titulos.has(normalizarTexto(titulo))) return;

          // Arquiva no Wayback (assíncrono da perspectiva do usuário — 8s de intervalo)
          const wayback = salvarEVerificarWayback(linkFinal);

          const linha = montarLinha(
            dataPub, new Date(), titulo, source, linkFinal,
            desc.replace(/<[^>]+>/g, '').substring(0, 500)
          );
          // Wayback preenchido; identifier e filename ficam em branco (Colab preenche)
          linha[COLS.WAYBACK.idx] = wayback.urlWayback;

          linhasParaInserir.push(linha);
          cache.urls.add(linkFinal);
          cache.urls.add(linkGoogle);
          cache.titulos.add(normalizarTexto(titulo));
          Logger.log(`✅ [RSS] ${titulo} → ${linkFinal}`);

          Utilities.sleep(CONFIG.INTERVALO_WAYBACK);
        });

      } catch (e) {
        Logger.log(`⚠️ Erro no feed "${termo}": ${e.message}`);
      }
    });

    if (linhasParaInserir.length > 0) escreverLinhasEmLote(sheet, linhasParaInserir);

    finalizarLog(stats, TERMOS_BUSCA_GOOGLE.length, linhasParaInserir.length, "OK");
    ss.toast(`${linhasParaInserir.length} notícia(s) do Google News adicionada(s).`, "Concluído", 6);

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    Logger.log(`❌ [Google News] ${e.message}`);
  } finally {
    lock.releaseLock();
  }
}

// =================================================================================
// 3️⃣ ARQUIVAR NO WAYBACK (substitui "Processar Fila Pendente")
// =================================================================================

/**
 * Percorre todas as linhas onde dc.relation.isformatof = "PENDENTE" ou "FALHA_WAYBACK_*"
 * e tenta arquivar no Wayback Machine.
 *
 * NÃO salva mais arquivos HTML/MHTML — essa responsabilidade é do Colab.
 * NÃO altera a coluna Processado — essa responsabilidade é do Colab.
 *
 * Também aproveita para:
 *  - Decodificar e corrigir links que ainda apontem para o Google
 *  - Remover linhas com termos geográficos proibidos
 */
function processarFilaPendencias() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução em andamento.", "Aviso", 6);
    return;
  }

  const ss          = SpreadsheetApp.getActiveSpreadsheet();
  const sheet       = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const stats       = iniciarLog("Wayback Pendências");
  const tempoInicio = Date.now();

  try {
    ss.toast("Arquivando pendências no Wayback...", "Wayback", 10);

    const dados           = sheet.getDataRange().getValues();
    const linhasProibidas = [];
    let   arquivados      = 0;

    for (let i = 1; i < dados.length; i++) {
      if (excedeuTempo(tempoInicio)) {
        Logger.log("⏱️ Tempo limite atingido. Retome na próxima execução.");
        break;
      }

      const linha   = dados[i];
      const titulo  = linha[COLS.TITLE.idx]     ? linha[COLS.TITLE.idx].toString()     : "";
      const pub     = linha[COLS.PUBLISHER.idx] ? linha[COLS.PUBLISHER.idx].toString() : "";
      const wayback = linha[COLS.WAYBACK.idx]   ? linha[COLS.WAYBACK.idx].toString()   : "";
      let   link    = linha[COLS.SOURCE.idx]    ? linha[COLS.SOURCE.idx].toString()    : "";

      // Remove linhas com termos proibidos — de baixo para cima depois do loop
      if (contemTermoProibido(`${titulo} ${pub}`)) {
        linhasProibidas.push(i + 1);
        Logger.log(`🚫 Proibido: ${titulo}`);
        continue;
      }

      const ehPendente = wayback === 'PENDENTE' || wayback.startsWith('FALHA_WAYBACK_');
      if (!ehPendente) continue;

      Logger.log(`🔄 Wayback: ${titulo}`);
      ss.toast(`Arquivando: ${titulo.substring(0, 45)}...`, "Wayback");

      // Resolve/limpa o link se ainda sujo
      const linkResolvido = resolverUrlFinal(link);
      if (linkResolvido.startsWith('http') && linkResolvido !== link) {
        link = linkResolvido;
        sheet.getRange(i + 1, COLS.SOURCE.col).setValue(link);
        Logger.log(`🔧 Link corrigido: ${link}`);
      }

      if (!link || !link.startsWith('http')) {
        sheet.getRange(i + 1, COLS.WAYBACK.col).setValue('FALHA_WAYBACK_LINK_INVALIDO');
        continue;
      }

      const resultado = salvarEVerificarWayback(link);
      sheet.getRange(i + 1, COLS.WAYBACK.col).setValue(resultado.urlWayback);

      if (resultado.urlWayback.startsWith('https://web.archive.org')) arquivados++;

      Utilities.sleep(CONFIG.INTERVALO_WAYBACK);
    }

    // Remove proibidos de baixo para cima
    for (let j = linhasProibidas.length - 1; j >= 0; j--) {
      sheet.deleteRow(linhasProibidas[j]);
    }

    finalizarLog(stats, arquivados + linhasProibidas.length, arquivados, "OK");
    ss.toast(`Wayback: ${arquivados} arquivados | ${linhasProibidas.length} removidos`, "Concluído", 8);

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    Logger.log(`❌ [Wayback Fila] ${e.message}`);
  } finally {
    lock.releaseLock();
  }
}

// =================================================================================
// 🧹 LIMPEZA E MANUTENÇÃO
// =================================================================================

function removerDuplicatasDaPlanilha() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    const ss    = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
    const ui    = SpreadsheetApp.getUi();
    const dados = sheet.getDataRange().getValues();

    const urlsVistas        = new Set();
    const titulosVistos     = new Set();
    const linhasParaDeletar = [];

    for (let i = 1; i < dados.length; i++) {
      const titulo = normalizarTexto(dados[i][COLS.TITLE.idx]);
      const link   = dados[i][COLS.SOURCE.idx] ? dados[i][COLS.SOURCE.idx].toString() : "";
      let dup = false;
      if (link && urlsVistas.has(link)) dup = true;
      if (titulo.length > 10 && titulosVistos.has(titulo)) dup = true;

      if (dup) {
        linhasParaDeletar.push(i + 1);
      } else {
        if (link)             urlsVistas.add(link);
        if (titulo.length > 10) titulosVistos.add(titulo);
      }
    }

    for (let j = linhasParaDeletar.length - 1; j >= 0; j--) {
      sheet.deleteRow(linhasParaDeletar[j]);
    }
    ui.alert(`✅ ${linhasParaDeletar.length} duplicata(s) removida(s).`);

  } finally {
    lock.releaseLock();
  }
}

// =================================================================================
// 🗑️ SINCRONIZAR DRIVE (agora busca arquivos .mhtml)
// =================================================================================

/**
 * Remove arquivos MHTML órfãos da pasta da planilha.
 * Um arquivo é considerado órfão se seu ID Drive não consta em nenhuma
 * célula da coluna dc.identifier.
 *
 * Filtro: apenas arquivos MHTML (message/rfc822).
 * Jamais apaga PDFs, imagens, planilhas ou outros tipos.
 */
function sincronizarDriveComPlanilha() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução em andamento.", "Aviso", 6);
    return;
  }

  const ss    = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const ui    = SpreadsheetApp.getUi();
  const stats = iniciarLog("Sincronizar Drive");

  try {
    const pasta      = _getPastaDestino(ss);
    const idPasta    = pasta.getId();
    const idPlanilha = ss.getId();
    const nomePasta  = pasta.getName();

    ss.toast(`Lendo pasta "${nomePasta}"...`, "Drive Sync", 10);

    // IDs válidos da planilha
    const dados      = sheet.getDataRange().getValues();
    const idsValidos = new Set();
    for (let i = 1; i < dados.length; i++) {
      const id = dados[i][COLS.IDENTIFIER.idx];
      if (id && id.toString().trim() !== "") idsValidos.add(id.toString().trim());
    }
    Logger.log(`📋 [Drive Sync] ${idsValidos.size} ID(s) na planilha.`);

    // Lista MHTMLs da pasta
    let mhtmls = [];
    try {
      mhtmls = _listarMhtmlsDaPastaComDriveApi(idPasta);
    } catch (e) {
      Logger.log(`⚠️ Drive API falhou (${e.message}). Usando fallback.`);
      mhtmls = _listarMhtmlsDaPastaFallback(pasta);
    }

    const protegidos = [];
    const paraApagar = [];

    mhtmls.forEach(arq => {
      if (arq.id === idPlanilha) return;
      if (idsValidos.has(arq.id)) protegidos.push(arq);
      else paraApagar.push(arq);
    });

    if (paraApagar.length === 0) {
      ui.alert("✅ Drive sincronizado",
        `Pasta: "${nomePasta}"\nTodos os ${protegidos.length} MHTML(s) constam na planilha.`,
        ui.ButtonSet.OK);
      finalizarLog(stats, protegidos.length, 0, "Nada a excluir");
      return;
    }

    const amostra = paraApagar.slice(0, 20).map((f, i) => `  ${i + 1}. ${f.nome}`).join("\n");
    const mais    = paraApagar.length > 20 ? `\n  ... e mais ${paraApagar.length - 20}.` : "";

    if (ui.alert("🗑️ Confirmar exclusão",
      `Pasta: "${nomePasta}"\n\n🟢 Protegidos: ${protegidos.length}\n🔴 Órfãos: ${paraApagar.length}\n\n` +
      `Serão movidos para a lixeira:\n${amostra}${mais}\n\n⚠️ Irreversível sem restauração manual.`,
      ui.ButtonSet.YES_NO) !== ui.Button.YES) {
      finalizarLog(stats, paraApagar.length, 0, "Cancelado");
      return;
    }

    let excluidos = 0, erros = 0;
    const logDet = [];

    paraApagar.forEach((arq, idx) => {
      ss.toast(`Excluindo ${idx + 1}/${paraApagar.length}: ${arq.nome.substring(0, 45)}...`, "Drive Sync");
      const ok = _excluirArquivoComRetry(arq.id, arq.nome);
      if (ok === true) {
        excluidos++;
        logDet.push([new Date(), "EXCLUÍDO", arq.nome, arq.id, arq.url || "", ""]);
      } else {
        erros++;
        logDet.push([new Date(), `ERRO: ${ok}`, arq.nome, arq.id, arq.url || "", ""]);
      }
      Utilities.sleep(300);
    });

    _gravarDetalheSincronizacao(ss, excluidos, erros, logDet, nomePasta);
    finalizarLog(stats, paraApagar.length, excluidos, erros > 0 ? `OK com ${erros} erro(s)` : "OK");
    ui.alert("✅ Sincronização concluída",
      `Pasta: "${nomePasta}"\n🟢 Protegidos: ${protegidos.length}\n🗑️ Excluídos: ${excluidos}\n❌ Erros: ${erros}`,
      ui.ButtonSet.OK);

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    ui.alert("❌ Erro", e.message, ui.ButtonSet.OK);
  } finally {
    lock.releaseLock();
  }
}

function _listarMhtmlsDaPastaComDriveApi(idPasta) {
  if (typeof Drive === 'undefined' || !Drive.Files) throw new Error("Drive API avançada não disponível.");
  const resultado = [];
  let   pageToken = null;
  do {
    const params = {
      // MHTML é armazenado no Drive como message/rfc822
      q:         `'${idPasta}' in parents and mimeType = 'message/rfc822' and trashed = false`,
      fields:    'nextPageToken, files(id, name, webViewLink)',
      pageSize:  200,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    };
    if (pageToken) params.pageToken = pageToken;

    let resp;
    for (let t = 1; t <= 3; t++) {
      try { resp = Drive.Files.list(params); break; }
      catch (e) { if (t === 3) throw e; Utilities.sleep(t * 2000); }
    }
    (resp.files || []).forEach(f => resultado.push({ id: f.id, nome: f.name, url: f.webViewLink || "" }));
    pageToken = resp.nextPageToken || null;
  } while (pageToken);
  return resultado;
}

function _listarMhtmlsDaPastaFallback(pasta) {
  const resultado = [];
  // Tenta filtrar por MIME; se falhar, filtra por extensão manualmente
  try {
    const iter = pasta.getFilesByType('message/rfc822');
    while (iter.hasNext()) {
      const f = iter.next();
      resultado.push({ id: f.getId(), nome: f.getName(), url: f.getUrl() });
    }
  } catch (e) {
    const iter = pasta.getFiles();
    while (iter.hasNext()) {
      const f    = iter.next();
      const nome = f.getName();
      if (nome.toLowerCase().endsWith('.mhtml') || f.getMimeType() === 'message/rfc822') {
        resultado.push({ id: f.getId(), nome, url: f.getUrl() });
      }
    }
  }
  return resultado;
}

function _excluirArquivoComRetry(id, nome) {
  for (let t = 1; t <= 3; t++) {
    try { DriveApp.getFileById(id).setTrashed(true); return true; }
    catch (e) { if (t === 3) return e.message; Utilities.sleep(t * 1500); }
  }
}

function _gravarDetalheSincronizacao(ss, excluidos, erros, detalhes, nomePasta) {
  if (!detalhes || detalhes.length === 0) return;
  try {
    const abaLog = garantirAbaLog(ss);
    abaLog.appendRow(["── INÍCIO SYNC DRIVE ──", new Date(), `Pasta: ${nomePasta}`, `Excluídos: ${excluidos}`, `Erros: ${erros}`, ""]);
    const hr = abaLog.getLastRow() + 1;
    abaLog.appendRow(["Timestamp", "Status", "Nome", "ID Drive", "URL", ""]);
    abaLog.getRange(hr, 1, 1, 5).setFontWeight('bold').setBackground('#fce5cd');
    if (detalhes.length > 0) {
      abaLog.getRange(abaLog.getLastRow() + 1, 1, detalhes.length, detalhes[0].length).setValues(detalhes);
    }
    abaLog.appendRow(["── FIM SYNC DRIVE ──", "", "", "", "", ""]);
  } catch (e) { Logger.log(`⚠️ Erro no log de sync: ${e.message}`); }
}

// =================================================================================
// 🔁 REPROCESSAR FALHAS WAYBACK
// =================================================================================

function reprocessarFalhasWayback() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução em andamento.", "Aviso", 6);
    return;
  }

  const ss          = SpreadsheetApp.getActiveSpreadsheet();
  const sheet       = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const ui          = SpreadsheetApp.getUi();
  const stats       = iniciarLog("Reprocessar Falhas Wayback");
  const tempoInicio = Date.now();

  try {
    const dados = sheet.getDataRange().getValues();
    const linhasComFalha = [];

    for (let i = 1; i < dados.length; i++) {
      const wb = dados[i][COLS.WAYBACK.idx] ? dados[i][COLS.WAYBACK.idx].toString() : "";
      if (wb.startsWith("FALHA_WAYBACK_") || wb === "PENDENTE") linhasComFalha.push(i);
    }

    if (linhasComFalha.length === 0) {
      ui.alert("✅ Sem falhas", "Nenhuma linha com falha no Wayback.", ui.ButtonSet.OK);
      finalizarLog(stats, 0, 0, "Nenhuma falha");
      return;
    }

    if (ui.alert("🔁 Reprocessar Falhas",
      `${linhasComFalha.length} linha(s) com falha encontrada(s).\nDeseja tentar rearquivar?`,
      ui.ButtonSet.YES_NO) !== ui.Button.YES) return;

    let corrigidos = 0, aindaFalha = 0;

    linhasComFalha.forEach(i => {
      if (excedeuTempo(tempoInicio)) return;

      const linha  = dados[i];
      const titulo = linha[COLS.TITLE.idx]  ? linha[COLS.TITLE.idx].toString()  : "";
      let   link   = linha[COLS.SOURCE.idx] ? linha[COLS.SOURCE.idx].toString() : "";
      const linhaSheet = i + 1;

      ss.toast(`Rearquivando ${corrigidos + aindaFalha + 1}/${linhasComFalha.length}: ${titulo.substring(0, 35)}...`, "Wayback");

      // Resolve link se ainda sujo
      const linkResolvido = resolverUrlFinal(link);
      if (linkResolvido.startsWith('http') && linkResolvido !== link) {
        link = linkResolvido;
        sheet.getRange(linhaSheet, COLS.SOURCE.col).setValue(link);
      }

      if (!link || !link.startsWith('http')) {
        sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue("FALHA_WAYBACK_LINK_INVALIDO");
        aindaFalha++;
        return;
      }

      const resultado = salvarEVerificarWayback(link);

      if (resultado.urlWayback.startsWith("https://web.archive.org")) {
        sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue(resultado.urlWayback);
        corrigidos++;
        Logger.log(`✅ [Wayback] Corrigido: ${titulo}`);
      } else {
        sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue(resultado.urlWayback);
        aindaFalha++;
      }

      Utilities.sleep(CONFIG.INTERVALO_WAYBACK);
    });

    finalizarLog(stats, linhasComFalha.length, corrigidos, "OK");
    ui.alert("🔁 Relatório Wayback",
      `Total: ${linhasComFalha.length}\n✅ Corrigidos: ${corrigidos}\n❌ Ainda com falha: ${aindaFalha}`,
      ui.ButtonSet.OK);

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    ui.alert("❌ Erro", e.message, ui.ButtonSet.OK);
  } finally {
    lock.releaseLock();
  }
}

// =================================================================================
// 🔎 SANEAMENTO DE LINKS  (com retomada de progresso)
// =================================================================================

/**
 * Chaves usadas no PropertiesService para persistir o progresso do saneamento.
 * Armazenadas por script (ScriptProperties), portanto compartilhadas entre
 * usuários que acionam o script — mas o LockService garante execução única.
 */
const PROP_SANEAMENTO = {
  LINHA:    'SANEAMENTO_ULTIMA_LINHA',   // índice 1-based da próxima linha a processar
  VER_HTTP: 'SANEAMENTO_VER_HTTP',      // 'true'/'false' — mantém a escolha entre sessões
  TOTAL:    'SANEAMENTO_TOTAL_LINHAS',  // total de linhas da planilha quando iniciou
  RESOLVIDOS_ACUM: 'SANEAMENTO_RESOLVIDOS', // contador acumulado entre sessões
  VAZIOS_ACUM:     'SANEAMENTO_VAZIOS',
  HTTP_OK_ACUM:    'SANEAMENTO_HTTP_OK',
  HTTP_FALHA_ACUM: 'SANEAMENTO_HTTP_FALHA',
};

/**
 * Limpa o progresso salvo do saneamento, permitindo reiniciar do zero.
 * Disponível no menu para o usuário forçar um reinício.
 */
function limparProgressoSaneamento() {
  const ui    = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const linha = props.getProperty(PROP_SANEAMENTO.LINHA);

  if (!linha || linha === '2') {
    ui.alert("ℹ️ Nenhum progresso salvo", "O saneamento não tem execução anterior para limpar.", ui.ButtonSet.OK);
    return;
  }

  if (ui.alert("🗑️ Limpar progresso",
    `Progresso salvo: linha ${linha} de ${props.getProperty(PROP_SANEAMENTO.TOTAL) || '?'}.\n\nDeseja apagar e reiniciar do zero?`,
    ui.ButtonSet.YES_NO) === ui.Button.YES) {
    Object.values(PROP_SANEAMENTO).forEach(k => props.deleteProperty(k));
    ui.alert("✅ Progresso limpo. A próxima execução começará da linha 2.");
  }
}

/**
 * Saneia os links da planilha, retomando de onde parou na última execução.
 *
 * O QUE FAZ:
 *  1. RETOMADA: salva o índice da última linha processada no PropertiesService.
 *     Na próxima execução, oferece continuar de onde parou ou reiniciar.
 *
 *  2. DETECÇÃO DE LINKS GOOGLE: identifica e resolve qualquer link que ainda
 *     aponte para domínios do Google, incluindo:
 *       - https://news.google.com/rss/articles/CBMi...?oc=5  (RSS do Google News)
 *       - https://www.google.com/url?url=...&amp;ct=ga...     (redirect com &amp;)
 *       - https://news.google.com/articles/...               (artigos diretos)
 *
 *  3. VERIFICAÇÃO HTTP (opcional): testa se a URL de destino está acessível.
 *
 *  4. SEGURANÇA: linhas já com Wayback arquivado nunca têm a coluna Wayback
 *     sobrescrita. Nenhuma linha é deletada.
 */
function saneamentoDeLinks() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActiveSpreadsheet()
      .toast("⚠️ Outra execução em andamento.", "Aviso", 6);
    return;
  }

  const ss    = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  const ui    = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const stats = iniciarLog("Saneamento de Links");

  try {
    const dados       = sheet.getDataRange().getValues();
    const totalLinhas = dados.length - 1; // Desconsidera cabeçalho
    if (totalLinhas < 1) { ui.alert("Planilha vazia."); return; }

    // ── Decide ponto de início ─────────────────────────────────────────────────
    const linhaSalva     = parseInt(props.getProperty(PROP_SANEAMENTO.LINHA) || '2');
    const totalSalvo     = parseInt(props.getProperty(PROP_SANEAMENTO.TOTAL) || '0');
    const temProgresso   = linhaSalva > 2 && totalSalvo === totalLinhas + 1;
    let   linhaInicio    = 2; // 1-based (linha 1 é cabeçalho)
    let   verificarHTTP  = false;

    if (temProgresso) {
      // Há progresso de sessão anterior compatível com a planilha atual
      const resp = ui.alert(
        "🔎 Saneamento — Progresso Salvo",
        `Execução anterior parou na linha ${linhaSalva} de ${totalLinhas + 1} ` +
        `(${totalLinhas + 1 - linhaSalva} linha(s) restantes).\n\n` +
        `✅ SIM  → Continuar de onde parou\n` +
        `❌ NÃO → Reiniciar do começo\n` +
        `Cancelar → Sair sem executar`,
        ui.ButtonSet.YES_NO_CANCEL
      );

      if (resp === ui.Button.CANCEL) {
        finalizarLog(stats, 0, 0, "Cancelado pelo usuário");
        return;
      }

      if (resp === ui.Button.YES) {
        linhaInicio   = linhaSalva;
        verificarHTTP = props.getProperty(PROP_SANEAMENTO.VER_HTTP) === 'true';
        ss.toast(`Retomando do saneamento a partir da linha ${linhaInicio}...`, "Saneamento", 5);
      } else {
        // Reiniciar: limpa progresso salvo
        Object.values(PROP_SANEAMENTO).forEach(k => props.deleteProperty(k));
      }
    }

    // Se não retomou de sessão anterior, pergunta sobre verificação HTTP
    if (linhaInicio === 2) {
      verificarHTTP = ui.alert(
        "🔎 Saneamento de Links",
        `${totalLinhas} linha(s) para analisar.\n\n` +
        `Verificar acessibilidade HTTP de cada URL?\n\n` +
        `✅ SIM  → mais completo, porém ~${Math.ceil(totalLinhas * 1.5 / 60)} min estimados\n` +
        `❌ NÃO → apenas resolve links do Google (rápido)`,
        ui.ButtonSet.YES_NO
      ) === ui.Button.YES;

      // Salva a escolha para sessões seguintes (retomada)
      props.setProperty(PROP_SANEAMENTO.VER_HTTP,  verificarHTTP ? 'true' : 'false');
      props.setProperty(PROP_SANEAMENTO.TOTAL,     String(totalLinhas + 1));
      props.setProperty(PROP_SANEAMENTO.LINHA,     '2'); // início da sessão
    }

    // ── Contadores — acumula entre sessões ────────────────────────────────────
    const rel = {
      resolvidos: parseInt(props.getProperty(PROP_SANEAMENTO.RESOLVIDOS_ACUM) || '0'),
      vazios:     parseInt(props.getProperty(PROP_SANEAMENTO.VAZIOS_ACUM)     || '0'),
      httpOk:     parseInt(props.getProperty(PROP_SANEAMENTO.HTTP_OK_ACUM)    || '0'),
      httpFalha:  parseInt(props.getProperty(PROP_SANEAMENTO.HTTP_FALHA_ACUM) || '0'),
      interrompido: false,
    };

    const detalhes    = [];   // Ocorrências desta sessão (para o log)
    const tempoInicio = Date.now();

    // ── Loop principal ────────────────────────────────────────────────────────
    // i é o índice no array dados[] (0-based, dados[0] = cabeçalho)
    // linhaSheet = número real no Sheets (1-based)
    // linhaInicio é 1-based, então o índice no array = linhaInicio - 1
    for (let i = linhaInicio - 1; i < dados.length; i++) {

      if (excedeuTempo(tempoInicio)) {
        rel.interrompido = true;
        // Salva a próxima linha a processar (i+1 → 1-based = i+2)
        props.setProperty(PROP_SANEAMENTO.LINHA, String(i + 2));
        _salvarContadoresSaneamento(props, rel);
        Logger.log(`⏱️ [Saneamento] Interrompido na linha ${i + 2}. Retome na próxima execução.`);
        break;
      }

      const linha       = dados[i];
      const linhaSheet  = i + 1; // 1-based
      const titulo      = linha[COLS.TITLE.idx]   ? linha[COLS.TITLE.idx].toString()   : `(linha ${linhaSheet})`;
      let   link        = linha[COLS.SOURCE.idx]  ? linha[COLS.SOURCE.idx].toString()  : "";
      const wbAtual     = linha[COLS.WAYBACK.idx] ? linha[COLS.WAYBACK.idx].toString() : "";
      const wbArquivado = wbAtual.startsWith("https://web.archive.org");

      const progresso   = i - (linhaInicio - 1);
      const total_sess  = dados.length - (linhaInicio - 1);
      ss.toast(`Saneando ${progresso}/${total_sess}: ${titulo.substring(0, 35)}...`, "Saneamento");

      // ── Verificação 1: link vazio ──────────────────────────────────────────
      if (!link || link.trim() === "") {
        if (!wbArquivado) sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue("FALHA_SOURCE_VAZIO");
        detalhes.push([linhaSheet, "VAZIO", titulo, "", "", ""]);
        rel.vazios++;
        continue;
      }

      // ── Verificação 2: link do Google que precisa ser resolvido ───────────
      //
      // Detecta QUALQUER variante de link do Google que ainda não chegou
      // ao endereço real da notícia:
      //   • news.google.com/rss/articles/CBMi...   (RSS com base64)
      //   • news.google.com/articles/...           (variante sem /rss/)
      //   • [www.google.com/url?url=...&amp;ct=ga](https://www.google.com/url?url=...&amp;ct=ga)   (redirect com entidade HTML)
      //   • news.google.com/read/...               (leitura direta)
      //   • qualquer URL com &amp; não decodificado
      const precisaResolver =
        /news\.google\.com|www\.google\.com\/url|&amp;/.test(link) ||
        link.includes('/articles/');

      if (precisaResolver) {
        Utilities.sleep(800); // Respeita rate limit do Google

        const linkResolvido = resolverUrlFinal(link);

        if (linkResolvido &&
            linkResolvido.startsWith("http") &&
            linkResolvido !== link &&
            !_ehDominioGoogle(linkResolvido)) {
          // ✅ Link resolvido com sucesso para URL real do veículo
          sheet.getRange(linhaSheet, COLS.SOURCE.col).setValue(linkResolvido);
          detalhes.push([linhaSheet, "RESOLVIDO", titulo, link, linkResolvido, ""]);
          rel.resolvidos++;
          Logger.log(`🔧 [Saneamento] L${linhaSheet}: ${link.substring(0, 60)} → ${linkResolvido.substring(0, 60)}`);
          link = linkResolvido;
        } else if (linkResolvido === link) {
          // Sem mudança — link pode já estar correto ou resolução não alterou
          // Não grava erro, apenas segue para verificação HTTP se solicitado
        } else {
          // ❌ Resolução falhou ou retornou URL ainda do Google
          const motivo = _ehDominioGoogle(linkResolvido)
            ? "FALHA_RESOLUCAO_PERMANECE_GOOGLE"
            : "FALHA_RESOLUCAO";
          if (!wbArquivado) sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue(motivo);
          detalhes.push([linhaSheet, motivo, titulo, link, linkResolvido || "", ""]);
          Logger.log(`❌ [Saneamento] L${linhaSheet} ${motivo}: ${link.substring(0, 60)}`);
          rel.httpFalha++;
          continue;
        }
      }

      // ── Verificação 3: acessibilidade HTTP (opcional) ─────────────────────
      if (verificarHTTP) {
        Utilities.sleep(1200);
        try {
          const resp = UrlFetchApp.fetch(link, {
            method:             'get',
            muteHttpExceptions: true,
            followRedirects:    true,
          });
          const code = resp.getResponseCode();
          if (code >= 200 && code < 400) {
            rel.httpOk++;
          } else {
            if (!wbArquivado) sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue(`FALHA_HTTP_${code}`);
            detalhes.push([linhaSheet, `HTTP_${code}`, titulo, link, "", ""]);
            rel.httpFalha++;
          }
        } catch (e) {
          if (!wbArquivado) sheet.getRange(linhaSheet, COLS.WAYBACK.col).setValue("FALHA_HTTP_EXC");
          detalhes.push([linhaSheet, "HTTP_EXC", titulo, link, e.message.substring(0, 80), ""]);
          rel.httpFalha++;
        }
      }

      // Atualiza o ponteiro de progresso a cada linha processada
      props.setProperty(PROP_SANEAMENTO.LINHA, String(i + 2)); // próxima linha
    }

    // ── Grava log e resultado ──────────────────────────────────────────────────
    _gravarDetalheSaneamento(ss, detalhes);
    _salvarContadoresSaneamento(props, rel);

    const linhasProcessadas = (linhaInicio - 1) + detalhes.length;

    // Se concluiu tudo, limpa o progresso salvo
    if (!rel.interrompido) {
      Object.values(PROP_SANEAMENTO).forEach(k => props.deleteProperty(k));
    }

    finalizarLog(stats, totalLinhas, rel.resolvidos, rel.interrompido ? "INTERROMPIDO" : "OK");

    const msgRetomada = rel.interrompido
      ? `\n\n⏱️ Interrompido por limite de tempo.\nExecute novamente para continuar — o progresso foi salvo.`
      : `\n✅ Saneamento concluído para todas as ${totalLinhas} linhas.`;

    const msgHTTP = verificarHTTP
      ? `\n✅ HTTP acessível:  ${rel.httpOk}\n❌ HTTP com falha: ${rel.httpFalha}`
      : "";

    ui.alert(
      "🔎 Relatório — Saneamento de Links",
      `Total de linhas: ${totalLinhas}\n` +
      `🔧 Links do Google resolvidos: ${rel.resolvidos}\n` +
      `⛔ Links vazios detectados:    ${rel.vazios}` +
      msgHTTP + msgRetomada,
      ui.ButtonSet.OK
    );

  } catch (e) {
    finalizarLog(stats, 0, 0, `ERRO: ${e.message}`);
    ui.alert("❌ Erro no Saneamento", e.message, ui.ButtonSet.OK);
    Logger.log(`❌ [Saneamento] ${e.message}`);
  } finally {
    lock.releaseLock();
  }
}

/** Persiste os contadores acumulados no PropertiesService. */
function _salvarContadoresSaneamento(props, rel) {
  props.setProperty(PROP_SANEAMENTO.RESOLVIDOS_ACUM, String(rel.resolvidos));
  props.setProperty(PROP_SANEAMENTO.VAZIOS_ACUM,     String(rel.vazios));
  props.setProperty(PROP_SANEAMENTO.HTTP_OK_ACUM,    String(rel.httpOk));
  props.setProperty(PROP_SANEAMENTO.HTTP_FALHA_ACUM, String(rel.httpFalha));
}

function _gravarDetalheSaneamento(ss, detalhes) {
  if (!detalhes || detalhes.length === 0) return;
  try {
    const abaLog = garantirAbaLog(ss);
    abaLog.appendRow(["── INÍCIO SANEAMENTO ──", new Date(), `${detalhes.length} ocorrência(s)`, "", "", ""]);
    const hr = abaLog.getLastRow() + 1;
    abaLog.appendRow(["Linha", "Tipo", "Título", "Link Antes", "Link Depois", ""]);
    abaLog.getRange(hr, 1, 1, 5).setFontWeight('bold').setBackground('#d9ead3');
    if (detalhes.length > 0) {
      abaLog.getRange(abaLog.getLastRow() + 1, 1, detalhes.length, detalhes[0].length).setValues(detalhes);
    }
    abaLog.appendRow(["── FIM SANEAMENTO ──", "", "", "", "", ""]);
  } catch (e) { Logger.log(`⚠️ Erro no log de saneamento: ${e.message}`); }
}

// =================================================================================
// 📊 DASHBOARD
// =================================================================================

function criarOuAtualizarDashboard() {
  const ss    = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.ABA_NOTICIAS);
  if (!sheet || sheet.getLastRow() < 2) {
    SpreadsheetApp.getUi().alert("Nenhum dado na aba Noticias.");
    return;
  }

  let dash = ss.getSheetByName('Dashboard');
  if (!dash) { dash = ss.insertSheet('Dashboard'); dash.setTabColor('#0c4b33'); }
  else { dash.clearContents(); dash.clearFormats(); }

  const dados = sheet.getDataRange().getValues();
  const porFonte  = {}, porMes = {};
  const porStatus = { SIM: 0, NAO: 0, ERRO: 0, OUTRO: 0 };
  const porWayback = { OK: 0, PENDENTE: 0, FALHA: 0 };
  let total = 0;

  for (let i = 1; i < dados.length; i++) {
    const linha = dados[i];
    const fonte   = linha[COLS.PUBLISHER.idx]  ? linha[COLS.PUBLISHER.idx].toString()  : "Desconhecida";
    const proc    = linha[COLS.PROCESSADO.idx] ? linha[COLS.PROCESSADO.idx].toString().trim().toUpperCase() : "";
    const wayback = linha[COLS.WAYBACK.idx]    ? linha[COLS.WAYBACK.idx].toString()    : "";
    const data    = linha[COLS.DATE.idx];
    total++;

    porFonte[fonte] = (porFonte[fonte] || 0) + 1;

    if (data instanceof Date && !isNaN(data)) {
      const k = `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}`;
      porMes[k] = (porMes[k] || 0) + 1;
    }

    if      (proc === 'SIM')  porStatus.SIM++;
    else if (proc === 'NÃO')  porStatus.NAO++;
    else if (proc === 'ERRO') porStatus.ERRO++;
    else                      porStatus.OUTRO++;

    if      (wayback.startsWith('https://web.archive.org')) porWayback.OK++;
    else if (wayback === 'PENDENTE')                         porWayback.PENDENTE++;
    else if (wayback.startsWith('FALHA'))                    porWayback.FALHA++;
  }

  const COR_VERDE = '#0c4b33', COR_BRANCO = '#ffffff', COR_CINZA = '#f8f9fa';

  dash.getRange('A1').setValue('📊 DASHBOARD — CLIPPING TRE-PR').setFontSize(16).setFontWeight('bold').setFontColor(COR_VERDE);
  dash.getRange('A2').setValue(`Atualizado: ${formatarDataParaString(new Date())}`).setFontSize(9).setFontColor('#888888');

  // Resumo Geral
  dash.getRange('A4').setValue('RESUMO GERAL').setFontWeight('bold').setFontColor(COR_BRANCO).setBackground(COR_VERDE);
  dash.getRange('B4').setBackground(COR_VERDE);
  const resumo = [
    ['Total de notícias', total],
    ['✅ MHTML capturado (Colab)', porStatus.SIM],
    ['⏳ Aguardando Colab', porStatus.NAO],
    ['❌ Erro na captura', porStatus.ERRO],
    ['🗄️ Wayback OK', porWayback.OK],
    ['⏳ Wayback Pendente', porWayback.PENDENTE],
    ['🔴 Wayback com Falha', porWayback.FALHA],
  ];
  resumo.forEach(([l, v], idx) => {
    dash.getRange(5 + idx, 1).setValue(l);
    dash.getRange(5 + idx, 2).setValue(v).setHorizontalAlignment('center').setFontWeight('bold');
  });
  dash.getRange(`A5:B${4 + resumo.length}`).setBackground(COR_CINZA);

  // Por Fonte
  const fontesSorted = Object.entries(porFonte).sort((a, b) => b[1] - a[1]);
  dash.getRange('D4').setValue('FONTE / VEÍCULO').setFontWeight('bold').setFontColor(COR_BRANCO).setBackground(COR_VERDE);
  dash.getRange('E4').setValue('QTD').setFontWeight('bold').setFontColor(COR_BRANCO).setBackground(COR_VERDE).setHorizontalAlignment('center');
  fontesSorted.forEach(([f, q], idx) => {
    dash.getRange(5 + idx, 4).setValue(f);
    dash.getRange(5 + idx, 5).setValue(q).setHorizontalAlignment('center');
    if (idx % 2 === 0) dash.getRange(5 + idx, 4, 1, 2).setBackground(COR_CINZA);
  });

  // Por Mês
  const mesSorted = Object.entries(porMes).sort();
  dash.getRange('G4').setValue('MÊS').setFontWeight('bold').setFontColor(COR_BRANCO).setBackground(COR_VERDE);
  dash.getRange('H4').setValue('QTD').setFontWeight('bold').setFontColor(COR_BRANCO).setBackground(COR_VERDE).setHorizontalAlignment('center');
  mesSorted.forEach(([m, q], idx) => {
    dash.getRange(5 + idx, 7).setValue(m);
    dash.getRange(5 + idx, 8).setValue(q).setHorizontalAlignment('center');
    if (idx % 2 === 0) dash.getRange(5 + idx, 7, 1, 2).setBackground(COR_CINZA);
  });

  dash.autoResizeColumns(1, 8);
  ss.toast('📊 Dashboard atualizado!', 'Concluído', 5);
}

// =================================================================================
// 📝 LOG DE EXECUÇÕES
// =================================================================================

function garantirAbaLog(ss) {
  let abaLog = ss.getSheetByName(CONFIG.ABA_LOG);
  if (!abaLog) {
    abaLog = ss.insertSheet(CONFIG.ABA_LOG);
    abaLog.setTabColor('#888888');
    abaLog.appendRow(['Timestamp', 'Módulo', 'Processados', 'Capturados', 'Status', 'Duração (s)']);
    abaLog.getRange('1:1').setFontWeight('bold').setBackground('#444444').setFontColor('#ffffff');
  }
  return abaLog;
}

function iniciarLog(modulo) {
  return { modulo, inicio: new Date(), processados: 0 };
}

function finalizarLog(stats, processados, capturados, status) {
  try {
    const ss     = SpreadsheetApp.getActiveSpreadsheet();
    const abaLog = garantirAbaLog(ss);
    const dur    = Math.round((new Date() - stats.inicio) / 1000);
    abaLog.appendRow([new Date(), stats.modulo, processados, capturados, status, dur]);
  } catch (e) { Logger.log(`⚠️ Erro ao gravar log: ${e.message}`); }
}

// =================================================================================
// 🛠️ FUNÇÕES AUXILIARES
// =================================================================================

/**
 * Monta uma linha com NUM_COLUNAS elementos.
 *
 * dc.identifier e filename ficam vazios — serão preenchidos pelo Colab após
 * capturar o MHTML e registrar o ID do arquivo no Drive.
 *
 * dc.format = "message/rfc822" (padrão MHTML).
 * Processado = "NÃO" sinaliza para o Colab que esta linha aguarda captura.
 * Wayback = recebe o valor passado (normalmente "PENDENTE" ou URL do Wayback).
 */
function montarLinha(dataPub, dataColeta, titulo, publisher, source, descricao, direitos, wayback) {
  const linha = new Array(NUM_COLUNAS).fill("");
  linha[COLS.DATE.idx]        = dataPub;
  linha[COLS.ACQUIRED.idx]    = dataColeta;
  linha[COLS.TITLE.idx]       = titulo;
  linha[COLS.PUBLISHER.idx]   = publisher;
  linha[COLS.SOURCE.idx]      = source;
  linha[COLS.DESCRIPTION.idx] = descricao || "";
  linha[COLS.SUBJECT.idx]     = "Justiça Eleitoral";
  linha[COLS.FORMAT.idx]      = "message/rfc822";  // MHTML
  linha[COLS.IDENTIFIER.idx]  = "";                // ← Colab preenche
  linha[COLS.FILENAME.idx]    = "";                // ← Colab preenche
  linha[COLS.LANGUAGE.idx]    = "pt-BR";
  linha[COLS.RIGHTS.idx]      = direitos || "";
  linha[COLS.WAYBACK.idx]     = wayback  || "PENDENTE";
  linha[COLS.PROCESSADO.idx]  = "NÃO";            // ← Colab muda para SIM/ERRO
  return linha;
}

function garantirCabecalho(sheet) {
  if (sheet.getLastRow() === 0) {
    const cab = Object.values(COLS).map(c => c.nome);
    sheet.appendRow(cab);
    sheet.getRange('1:1').setFontWeight('bold').setBackground('#0c4b33').setFontColor('#ffffff');
  }
}

function escreverLinhasEmLote(sheet, linhas) {
  if (!linhas || linhas.length === 0) return;
  sheet.getRange(sheet.getLastRow() + 1, 1, linhas.length, NUM_COLUNAS).setValues(linhas);
}

function getDadosExistentes(sheet) {
  const urls = new Set(), titulos = new Set();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { urls, titulos };

  sheet.getRange(2, 1, lastRow - 1, NUM_COLUNAS).getValues().forEach(r => {
    const url  = r[COLS.SOURCE.idx];
    const wb   = r[COLS.WAYBACK.idx];
    const tit  = r[COLS.TITLE.idx];
    if (url && url.toString().startsWith('http')) urls.add(url.toString().trim());
    if (wb  && wb.toString().startsWith('http'))  urls.add(wb.toString().trim());
    if (tit) titulos.add(normalizarTexto(tit));
  });

  return { urls, titulos };
}

/**
 * ✅ FIX: decodifica links do Google tratando &amp; antes de qualquer regex.
 * Não segue redirects HTTP — para isso use resolverUrlFinal().
 */
function decodificarLinkGoogle(url) {
  if (!url) return "";
  let u = url.toString().replace(/&amp;/gi, '&');

  if (u.includes("google.com/url")) {
    const m = u.match(/[?&](url|q)=([^&]+)/);
    if (m && m[2]) return decodeURIComponent(m[2]);
  }

  const mb64 = u.match(/articles\/([a-zA-Z0-9\-_]+)/);
  if (mb64 && mb64[1]) {
    try {
      const decoded = Utilities.newBlob(Utilities.base64DecodeWebSafe(mb64[1])).getDataAsString();
      const found   = decoded.match(/(https?:\/\/[a-zA-Z0-9\-\.]+\.[a-zA-Z]{2,}(\/[^\s<>"']*)?)/);
      if (found) return found[0];
    } catch (e) { /* Base64 inválido */ }
  }

  return u;
}

function salvarEVerificarWayback(url) {
  const saveUrl = `https://web.archive.org/save/${url}`;
  let tentativas = 0;

  while (tentativas <= CONFIG.MAX_RETRIES_WAYBACK) {
    try {
      const resp    = UrlFetchApp.fetch(saveUrl, { method: 'get', followRedirects: false, muteHttpExceptions: true });
      const code    = resp.getResponseCode();
      const headers = resp.getAllHeaders();

      if (code === 200 || code === 301 || code === 302) {
        const path = headers['Location'] || headers['content-location'] || headers['location'];
        if (path) {
          const full = path.startsWith('http') ? path : `https://web.archive.org${path}`;
          let linkLimpo = null;
          if (full.includes('/http')) {
            const parts = full.split('/http');
            if (parts.length > 1) linkLimpo = 'http' + parts.slice(1).join('/http');
          }
          return { urlWayback: full, linkLimpo };
        }
        const ts = Utilities.formatDate(new Date(), "GMT", "yyyyMMddHHmmss");
        return { urlWayback: `https://web.archive.org/web/${ts}/${url}`, linkLimpo: null };
      }

      if (code === 429) {
        // ✅ FIX: checa ambas as capitalizações do header, assim como já era
        // feito para Location — servidores podem responder com "retry-after"
        // em minúsculas, e o valor real do servidor era ignorado antes.
        const wait = parseInt(headers['Retry-After'] || headers['retry-after'] || '60', 10);
        Logger.log(`⏳ Wayback 429 — aguardando ${wait}s (tentativa ${tentativas + 1})`);
        Utilities.sleep(wait * 1000);
        tentativas++;
        continue;
      }

      return { urlWayback: `FALHA_WAYBACK_${code}`, linkLimpo: null };

    } catch (e) {
      return { urlWayback: `FALHA_WAYBACK_EXC: ${e.message}`, linkLimpo: null };
    }
  }
  return { urlWayback: `FALHA_WAYBACK_429`, linkLimpo: null };
}

function normalizarTexto(t) {
  if (!t) return "";
  return t.toString().toLowerCase().trim().replace(/\s+/g, ' ');
}

function contemTermoProibido(texto) {
  if (!texto) return false;
  const tl = texto.toLowerCase();
  return TERMOS_EXCLUSAO.some(t => {
    const tl2 = t.toLowerCase();
    if (tl2.length <= 3) return new RegExp(`\\b${tl2}\\b`, 'i').test(tl);
    return tl.includes(tl2);
  });
}

function excedeuTempo(inicio) {
  return (Date.now() - inicio) > CONFIG.TEMPO_LIMITE_EXECUCAO;
}

function _getPastaDestino(ss) {
  try {
    const p = DriveApp.getFileById(ss.getId()).getParents();
    if (p.hasNext()) return p.next();
  } catch (e) { Logger.log(`⚠️ Pasta pai: ${e.message}`); }
  return DriveApp.getRootFolder();
}

function formatarDataRSS(s) {
  try { const d = new Date(s); return isNaN(d) ? new Date() : d; } catch (e) { return new Date(); }
}

function formatarDataParaString(d) {
  try { return Utilities.formatDate(new Date(d), "GMT-3", "dd/MM/yyyy HH:mm:ss"); } catch (e) { return String(d); }
}
