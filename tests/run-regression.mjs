import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.TW_ROOT || join(HERE, '..');
const NODE = process.env.TW_NODE || process.execPath;

export const LIST = [
  'test_paper_engine.mjs', 'test_paper_fixes.mjs', 'test_quant.mjs', 'test_paper_risk.mjs',
  'test_quant_api.mjs', 'test_features_api.mjs', 'test_tw_backend.mjs', 'test_more_markets.mjs',
  'test_lw_assets.mjs', 'test_remove_cn.mjs', 'test_symbols_api.mjs',
  'browser_lw_lab.mjs', 'browser_lw_lab_draw.mjs', 'browser_lw_lab_autoload.mjs', 'browser_lw_lab_drawers.mjs',
  'browser_lw_lab_symbols.mjs', 'browser_lw_lab_structure.mjs', 'browser_main_draw_clear.mjs', 'browser_main_ctx_menu.mjs', 'browser_features.mjs', 'browser_index_market.mjs', 'browser_fx_market.mjs',
  'browser_quant.mjs', 'test_alert_engine.mjs', 'test_installer_av.mjs', 'test_installer_icon.mjs',
  'test_app_compliance.mjs', 'browser_conclusion_mask.mjs', 'browser_live_quote_status.mjs',
  'test_paper_fixed_point.mjs', 'test_alert_drawing.mjs', 'test_alert_sound.mjs', 'browser_alert_sound.mjs', 'browser_lw_lab_replay.mjs',
  'browser_main_draw_alert.mjs', 'browser_crypto_popular.mjs', 'browser_lw_lab_browse.mjs',
  'test_crypto_popular_refresh.mjs',
  'test_cloud_config.mjs', 'test_cloud_api.mjs', 'test_installer_modules.mjs',
  'test_release_latest.mjs', 'test_updater.mjs', 'test_update_helper_launch.mjs', 'browser_update.mjs',
  'test_crypto_live_quote.mjs', 'browser_lw_lab_crypto_live.mjs',
  'browser_alert_events_clear.mjs',
  'test_btc_dfv.mjs', 'test_btc_dfv_sources.mjs',
  'browser_lw_lab_btc_dfv.mjs', 'browser_lw_lab_btc_dfv_params.mjs', 'browser_main_btc_dfv.mjs',
  'browser_crypto_office.mjs'
];

const filter = process.argv[2] || '';
// TW_ONLY_FAILED：指定檔案清單時只跑清單內的測試檔（CI 重試只跑失敗檔，省時）
const onlyFailedPath = process.env.TW_ONLY_FAILED || '';
let restrict = null;
if (onlyFailedPath) {
  try { restrict = new Set(readFileSync(onlyFailedPath, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean)); }
  catch { restrict = null; }
}
const failedFilePath = process.env.TW_FAILED_FILE || '';
let failed = 0, ran = 0;
const failedFiles = [];
for (const f of LIST) {
  if (filter && !f.includes(filter)) continue;
  if (restrict && !restrict.has(f)) continue;
  ran++;
  const r = spawnSync(NODE, [join(HERE, f)], { encoding: 'utf8', timeout: 420000, windowsHide: true, cwd: ROOT });
  const out = (r.stdout || '') + (r.stderr || '');
  const sum = (out.split(/\r?\n/).filter(l => l.includes('SUMMARY'))).pop() || (out.split(/\r?\n/).filter(Boolean).pop() || '');
  const ok = r.status === 0;
  if (!ok) { failed++; failedFiles.push(f); }
  console.log('[' + (ok ? 'OK  ' : 'FAIL') + '] ' + f.padEnd(28) + ' ' + sum.trim());
  if (!ok) {
    // 失敗時列出所有 FAIL／例外行，並附上檔尾內容，方便定位上游限流或時序問題
    const lines = out.split(/\r?\n/);
    const flagged = lines.filter(l => /^FAIL/.test(l) || /TEST ERROR/.test(l));
    if (flagged.length) console.log(flagged.map(l => '        ' + l).join('\n'));
    console.log(lines.slice(-20).map(l => '        ' + l).join('\n'));
  }
}
console.log('REGRESSION_FILES=' + ran + ' FAILED_FILES=' + failed);
if (failedFilePath) { try { writeFileSync(failedFilePath, failedFiles.join('\n')); } catch {} }
process.exit(failed ? 1 : 0);