# ==============================================================================
#  CÉLULA 3 — Script principal (Google Colab)
# ==============================================================================
#
#  Captura páginas web como arquivos .mhtml a partir de URLs listadas numa
#  planilha do Google Sheets e grava o resultado no Google Drive.
#
#  Variáveis de configuração esperadas (definidas nas células anteriores):
#      OUTPUT_FOLDER  : str  — pasta de saída no Drive
#      SPREADSHEET_ID : str  — ID da planilha
#      MAX_ATTEMPTS   : int  — tentativas por URL (ex.: 3)
#      PAGE_TIMEOUT   : int  — timeout de navegação em ms (ex.: 60000)
#      BATCH_SIZE     : int  — nº de linhas por flush no Sheets (ex.: 10)
#
#  NÃO faz parte do projeto Apps Script — ver .claspignore.
# ==============================================================================

import os
import re
import time
import asyncio
import gspread
from google.auth import default
from google.colab import auth, drive
from playwright.async_api import async_playwright, TimeoutError as PlaywrightTimeout

# --------------------------------------------------------------------------
# 1. Autenticação e montagem do Drive
# --------------------------------------------------------------------------
print("🔐 Autenticando...")
auth.authenticate_user()
creds, _ = default()
gc = gspread.authorize(creds)

print("📂 Montando Google Drive...")
drive.mount('/content/drive', force_remount=False)
os.makedirs(OUTPUT_FOLDER, exist_ok=True)
print(f"✅ Pasta de saída pronta: {OUTPUT_FOLDER}")

# --------------------------------------------------------------------------
# 2. Leitura da planilha
# --------------------------------------------------------------------------
print("\n📊 Lendo planilha...")
worksheet  = gc.open_by_key(SPREADSHEET_ID).sheet1
all_values = worksheet.get_all_values()

if not all_values:
    raise RuntimeError("Planilha vazia ou sem cabeçalho.")

headers   = all_values[0]
data_rows = all_values[1:]

try:
    processado_idx = headers.index('Processado')
    dc_source_idx  = headers.index('dc.source')
    filename_idx   = headers.index('filename')
except ValueError as e:
    raise RuntimeError(f"Coluna não encontrada nos cabeçalhos: {e}")

pendentes = sum(1 for r in data_rows if r[processado_idx].strip().upper() == 'NÃO')
print(f"   Total de linhas : {len(data_rows)}")
print(f"   Pendentes (NÃO) : {pendentes}")

# --------------------------------------------------------------------------
# 3. Helpers
# --------------------------------------------------------------------------
# Domínios de anúncios/rastreamento que impedem a rede de estabilizar.
# Bloqueá-los acelera o carregamento e reduz falhas de captura MHTML.
BLOCK_KEYWORDS = (
    'doubleclick', 'googlesyndication', 'google-analytics', 'googletagmanager',
    'googletagservices', 'adservice', 'adsystem', 'facebook.net', 'connect.facebook',
    'hotjar', 'taboola', 'outbrain', 'criteo', 'scorecardresearch', 'quantserve',
    'amazon-adsystem', 'pubmatic', 'rubiconproject', 'moatads', 'adnxs',
)

USER_AGENT = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
    '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
)


def sanitize(name: str) -> str:
    """Remove caracteres inválidos do nome de arquivo."""
    return re.sub(r'[<>:"/\\|?*\n\r\t]', '', name).strip()[:180] or "sem_titulo"


def sheets_retry(fn, *args, retries=3, wait=5):
    """Chama a API do Sheets com retry e backoff em caso de quota."""
    for attempt in range(1, retries + 1):
        try:
            return fn(*args)
        except gspread.exceptions.APIError:
            if attempt == retries:
                raise
            print(f"   ⚠️  Quota Sheets (tentativa {attempt}/{retries}) — aguardando {wait}s...")
            time.sleep(wait)
            wait *= 2


async def block_trackers(route):
    """Aborta requisições de ads/trackers para a rede estabilizar mais rápido."""
    if any(k in route.request.url for k in BLOCK_KEYWORDS):
        await route.abort()
    else:
        await route.continue_()


async def settle_page(page):
    """Estabiliza a página antes de capturar: espera 'load', tenta networkidle
    (sem falhar se não vier), rola até o fim para carregar imagens lazy-load."""
    try:
        await page.wait_for_load_state('load', timeout=PAGE_TIMEOUT)
    except PlaywrightTimeout:
        pass  # 'domcontentloaded' já basta para capturar

    # networkidle é opcional — muitos sites nunca ficam ociosos.
    try:
        await page.wait_for_load_state('networkidle', timeout=5000)
    except PlaywrightTimeout:
        pass

    # Rola a página para disparar carregamento de conteúdo lazy-load.
    try:
        await page.evaluate("""async () => {
            await new Promise(resolve => {
                let y = 0;
                const step = 400;
                const timer = setInterval(() => {
                    window.scrollBy(0, step);
                    y += step;
                    if (y >= document.body.scrollHeight) {
                        clearInterval(timer);
                        window.scrollTo(0, 0);
                        resolve();
                    }
                }, 100);
            });
        }""")
    except Exception:
        pass

    # Pequena folga para a árvore de renderização assentar antes do snapshot.
    await page.wait_for_timeout(1500)


async def capture_mhtml(context, page, snapshot_retries=2):
    """Captura MHTML via CDP com retry interno (o erro 'Failed to generate
    MHTML' costuma ser transitório e passa na 2ª tentativa)."""
    last_err = None
    for _ in range(snapshot_retries):
        cdp = await context.new_cdp_session(page)
        try:
            result = await cdp.send('Page.captureSnapshot', {'format': 'mhtml'})
            return result['data']
        except Exception as e:
            last_err = e
            await page.wait_for_timeout(1000)  # deixa a página assentar e tenta de novo
        finally:
            await cdp.detach()
    raise last_err

# --------------------------------------------------------------------------
# 4. Loop principal (async — necessário para o Playwright)
# --------------------------------------------------------------------------
async def main():
    processados = erros = ignorados = 0
    batch: list[dict] = []

    def flush():
        """Envia atualizações acumuladas para o Sheets em uma única chamada."""
        if not batch:
            return
        sheets_retry(worksheet.batch_update, batch)
        print(f"   💾 Batch enviado: {len(batch)} células.")
        batch.clear()

    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=['--no-sandbox'])
        context = await browser.new_context(
            locale='pt-BR',
            user_agent=USER_AGENT,
            viewport={'width': 1366, 'height': 900},
        )
        await context.route('**/*', block_trackers)

        for idx, row in enumerate(data_rows, start=2):
            status = row[processado_idx].strip().upper()

            if status != 'NÃO':
                ignorados += 1
                continue

            url = row[dc_source_idx].strip()
            if not url:
                print(f"   ⚠️  Linha {idx}: dc.source vazio — pulando.")
                ignorados += 1
                continue

            success = False

            for attempt in range(1, MAX_ATTEMPTS + 1):
                page = await context.new_page()
                try:
                    print(f"\n🌐 [{idx}] Tentativa {attempt}: {url[:80]}")

                    # domcontentloaded é robusto; networkidle trava em sites com ads.
                    await page.goto(url, wait_until='domcontentloaded', timeout=PAGE_TIMEOUT)
                    await settle_page(page)

                    title    = await page.title() or "sem_titulo"
                    filename = sanitize(title) + '.mhtml'
                    filepath = os.path.join(OUTPUT_FOLDER, filename)

                    data = await capture_mhtml(context, page)

                    with open(filepath, 'w', encoding='utf-8') as f:
                        f.write(data)

                    batch.append({
                        'range': gspread.utils.rowcol_to_a1(idx, filename_idx + 1),
                        'values': [[filename]]
                    })
                    batch.append({
                        'range': gspread.utils.rowcol_to_a1(idx, processado_idx + 1),
                        'values': [['SIM']]
                    })

                    print(f"   ✅ Salvo: {filename}")
                    processados += 1
                    success = True
                    break

                except PlaywrightTimeout:
                    print(f"   ⏱️  Timeout (tentativa {attempt}/{MAX_ATTEMPTS})")

                except Exception as e:
                    print(f"   ❌ Erro (tentativa {attempt}/{MAX_ATTEMPTS}): {e}")

                finally:
                    await page.close()

                # Backoff entre tentativas (não na última).
                if not success and attempt < MAX_ATTEMPTS:
                    await asyncio.sleep(2 * attempt)

            if not success:
                batch.append({
                    'range': gspread.utils.rowcol_to_a1(idx, processado_idx + 1),
                    'values': [['ERRO']]
                })
                print(f"   🔴 Falhou após {MAX_ATTEMPTS} tentativas: {url[:80]}")
                erros += 1

            # Flush periódico para preservar progresso
            if len(batch) >= BATCH_SIZE * 2:
                flush()

        await browser.close()

    # Flush final
    flush()

    print(f"\n{'=' * 48}")
    print(f"✅ Processados com sucesso : {processados}")
    print(f"🔴 Erros                   : {erros}")
    print(f"⏭️  Ignorados               : {ignorados}")
    print(f"{'=' * 48}")


# O Colab já roda em ambiente async — await funciona diretamente
await main()
