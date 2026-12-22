import { VoiceAlerts, VOICE_TTL, voiceKey, voiceEligible } from './voice-alerts.mjs';
import { createVoicePlayer } from './voice-player.mjs';
import { t } from './radar.mjs';

const $ = id => document.getElementById(id);
const prefsKey = 'memeCommunityVoiceV1', historyKey = 'memeCommunityVoiceHistoryV1';
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { localStorage.setItem(key, JSON.stringify(value)); };
let prefs = read(prefsKey, {}), enabled = false, online = false, snapshot = null, epoch = 0, busy = false;
let voiceLanguage = prefs.language === 'en' ? 'en' : 'zh';
let state = prefs.enabled ? 'click' : 'off';
let alertSequence = 0;
const tracker = new VoiceAlerts(), player = createVoicePlayer();
const volume = Number(prefs.volume);
$('voiceVolume').value = Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) : 50;
$('voiceLanguage').value = voiceLanguage;
const ignored = row => {
  const marks = read('robinhoodRadarManualMarksV1', {});
  const key = voiceKey(row), address = key.slice(key.indexOf(':') + 1);
  return (marks[key] || (row.chain === 'robinhood' ? marks[address] : null))?.decision === 'ignored';
};
const statusKeys = {
  off: 'voiceOff', click: 'voiceClick', ready: 'voiceReady', observation: 'voiceObservation',
  unverified: 'voiceUnverified', loading: 'voiceLoading', error: 'voiceError',
  noVoice: 'voiceNoVoice', offline: 'voiceOffline', muted: 'voiceMuted', unsupported: 'voiceUnsupported'
};
function paint() {
  const unavailable = online && snapshot?.alertsAvailable === false;
  $('voiceTitle').textContent = t('voiceTitle'); $('voiceHelp').textContent = t('voiceHelp');
  $('voiceEnable').textContent = t(enabled || unavailable ? 'voicePreview' : 'voiceEnable');
  $('voiceStop').textContent = t('voiceStop'); $('voiceStop').hidden = !enabled && state !== 'loading';
  $('voiceLanguageLabel').textContent = t('voiceLanguage'); $('voiceLanguage').setAttribute('aria-label', t('voiceLanguage'));
  $('voiceVolumeLabel').textContent = t('voiceVolume'); $('voiceVolume').setAttribute('aria-label', t('voiceVolume'));
  const status = unavailable && !['loading', 'error', 'noVoice', 'unsupported'].includes(state) ? 'unverified'
    : state === 'ready' && snapshot?.mode === 'observation' ? 'observation' : state;
  $('voiceStatus').textContent = t(statusKeys[status] || statusKeys.error);
}
function savePrefs() { prefs = { enabled, volume: Number($('voiceVolume').value), language: voiceLanguage }; write(prefsKey, prefs); }
function unlockOrPrepare(started) {
  try { player.unlock(voiceLanguage); return null; }
  catch (error) {
    if (!/^(?:chinese|english)_voice_missing$/.test(error.message)) throw error;
    return player.prepare(voiceLanguage, { timeoutMs: 2000 }).then(() => {
      if (started !== epoch) return false;
      player.unlock(voiceLanguage);
      return true;
    });
  }
}
async function notify() {
  if (!enabled || !online || snapshot?.alertsAvailable === false || state === 'loading' || busy) return;
  if (!player.ready) { state = 'click'; paint(); return; }
  if (Number($('voiceVolume').value) === 0) { state = 'muted'; paint(); return; }
  busy = true;
  const started = epoch;
  try {
    await navigator.locks.request('meme-community-voice', { ifAvailable: true }, async lock => {
      if (!lock || started !== epoch || !enabled || !online || Number($('voiceVolume').value) === 0) return;
      const now = Date.now(), saved = read(historyKey, {});
      const notified = Object.fromEntries(Object.entries(saved.notified || {}).filter(([, at]) => Number.isFinite(at) && now - at < VOICE_TTL));
      const batch = tracker.batch(notified, now, ignored);
      if (!batch.length || now - (saved.lastAt || 0) < 60_000) return;
      let played = false, announcement = null, announcedRows = [];
      try {
        played = await player.play(Number($('voiceVolume').value) / 100, { language: voiceLanguage, mode: snapshot?.mode, onStart() {
          if (started !== epoch || !enabled || !online || Number($('voiceVolume').value) === 0) return false;
          const at = Date.now();
          // Speech may have waited in the browser queue. Recheck the latest
          // snapshot before displaying or acknowledging this actual playback.
          announcedRows = batch.flatMap(row => {
            const current = snapshot?.chains?.[row.chain]?.find(item => item && item.chain === row.chain && typeof item.address === 'string' && voiceKey(item) === voiceKey(row));
            return current && voiceEligible(current, at) && !ignored(current) ? [current] : [];
          });
          if (!announcedRows.length) return false;
          // The alert has been delivered once native speech actually starts.
          // Record it now, not on completion: switching tabs, muting, or an OS
          // interruption must not replay the same contract on the next poll.
          for (const row of announcedRows) notified[voiceKey(row)] = at;
          write(historyKey, { notified, lastAt: at });
          tracker.acknowledge(announcedRows, at);
          announcement = { id: ++alertSequence, startedAt: at, rows: announcedRows.map(row => ({
            source: row.source === 'observation' ? 'observation' : row.source === 'live' ? 'live' : 'audit', chain: row.chain, address: row.address,
            auditedAt: row.auditedAt, staleAt: row.staleAt
          })) };
          window.dispatchEvent(new CustomEvent('radar-voice-start', { detail: announcement }));
          return true;
        } });
      } finally {
        if (announcement) window.dispatchEvent(new CustomEvent('radar-voice-finish', { detail: { id: announcement.id, completed: played } }));
      }
    });
    if (enabled && started === epoch) { state = Number($('voiceVolume').value) === 0 ? 'muted' : online ? 'ready' : 'offline'; paint(); }
  } catch {
    if (started === epoch) {
      ++epoch; enabled = false; player.stop(); tracker.reset(); state = 'error'; paint();
      try { savePrefs(); } catch {}
    }
  }
  finally { busy = false; }
}
$('voiceEnable').addEventListener('click', async () => {
  if (player.playing || state === 'loading') return;
  const started = ++epoch;
  if (!enabled) { tracker.reset(); if (snapshot) tracker.ingest(snapshot, Date.now(), ignored); }
  state = 'loading'; paint();
  try {
    // Keep the warm-voice path synchronous within the click gesture. Only a
    // genuinely missing local voice waits for bounded asynchronous discovery.
    const preparing = unlockOrPrepare(started);
    if (preparing && !await preparing) return;
    if (started !== epoch) return;
    if (!navigator.locks?.request) throw new Error('browser_unsupported');
    const volume = Number($('voiceVolume').value) / 100;
    if (!(volume > 0)) {
      enabled = false; state = 'muted'; try { savePrefs(); } catch {} paint(); return;
    }
    const preview = player.play(volume, { language: voiceLanguage, mode: snapshot?.mode, onStart() {
      if (started !== epoch) return false;
      enabled = true; savePrefs(); state = online ? 'ready' : 'offline'; paint();
      return true;
    } }); // Preview does not consume candidates.
    const played = await preview;
    if (started !== epoch) return;
    if (!played || !enabled) throw new Error('speech_did_not_start');
    Promise.resolve().then(() => notify());
  } catch (error) { if (started === epoch) {
    enabled = false; state = /^(?:chinese|english)_voice_missing$/.test(error.message) ? 'noVoice' : navigator.locks?.request ? 'error' : 'unsupported';
    try { savePrefs(); } catch {} paint();
  } }
});
$('voiceStop').addEventListener('click', () => {
  ++epoch; enabled = false; tracker.reset(); player.stop(); state = 'off';
  try { savePrefs(); } catch {} paint();
});
$('voiceVolume').addEventListener('input', () => {
  ++epoch; tracker.reset(); if (snapshot) tracker.ingest(snapshot, Date.now(), ignored);
  player.stop(); state = enabled ? (Number($('voiceVolume').value) ? (online ? 'ready' : 'offline') : 'muted') : 'off';
  try { savePrefs(); } catch {} paint();
});
$('voiceLanguage').addEventListener('change', async () => {
  const next = $('voiceLanguage').value === 'en' ? 'en' : 'zh';
  if (next === voiceLanguage) return;
  const started = ++epoch; voiceLanguage = next; player.stop();
  try { savePrefs(); } catch {}
  if (!enabled) { state = 'off'; paint(); return; }
  state = 'loading'; paint();
  try {
    const preparing = unlockOrPrepare(started);
    if (preparing && !await preparing) return;
    if (started !== epoch) return;
    const volume = Number($('voiceVolume').value) / 100;
    if (!(volume > 0)) { state = 'muted'; savePrefs(); paint(); return; }
    const preview = player.play(volume, { language: voiceLanguage, mode: snapshot?.mode, onStart() {
      if (started !== epoch) return false;
      state = online ? 'ready' : 'offline'; savePrefs(); paint(); return true;
    } });
    const played = await preview;
    if (started !== epoch) return;
    if (!played) throw new Error('speech_did_not_start');
    if (started === epoch) Promise.resolve().then(() => notify());
  } catch (error) {
    if (started === epoch) {
      enabled = false; state = /^(?:chinese|english)_voice_missing$/.test(error.message) ? 'noVoice' : 'error';
      try { savePrefs(); } catch {} paint();
    }
  }
});
window.addEventListener('radar-snapshot', event => {
  if (!event.detail?.chains) return;
  const becameUnavailable = snapshot?.alertsAvailable !== false && event.detail.alertsAvailable === false;
  snapshot = event.detail; online = true;
  if (snapshot.alertsAvailable === false) {
    if (becameUnavailable) {
      ++epoch; tracker.reset(); player.stop();
      if (state === 'loading') state = enabled ? 'ready' : 'click';
    }
    paint(); return;
  }
  if (enabled) {
    if (Number($('voiceVolume').value) === 0) tracker.reset();
    tracker.ingest(snapshot, Date.now(), ignored); void notify();
  }
  paint();
});
window.addEventListener('storage', event => {
  if (event.key !== prefsKey) return;
  const incoming = read(prefsKey, {});
  ++epoch; player.stop(); tracker.reset(); if (snapshot) tracker.ingest(snapshot, Date.now(), ignored);
  if (Number.isFinite(incoming.volume)) $('voiceVolume').value = Math.max(0, Math.min(100, incoming.volume));
  const incomingLanguage = incoming.language === 'en' ? 'en' : 'zh';
  if (incomingLanguage !== voiceLanguage) { voiceLanguage = incomingLanguage; $('voiceLanguage').value = voiceLanguage; enabled = false; state = incoming.enabled ? 'click' : 'off'; }
  else if (!incoming.enabled) { enabled = false; state = 'off'; }
  else state = enabled ? (Number($('voiceVolume').value) === 0 ? 'muted' : online ? 'ready' : 'offline') : 'click';
  paint(); // Another tab can silence this one, but cannot unlock its browser audio.
});
window.addEventListener('radar-offline', () => {
  online = false; snapshot = null; ++epoch; tracker.reset(); player.stop();
  if (enabled) state = 'offline';
  else if (state === 'loading') state = 'click';
  paint();
});
window.addEventListener('radar-locale', () => { paint(); });
window.addEventListener('pagehide', () => { ++epoch; enabled = false; tracker.reset(); player.stop(); state = 'click'; paint(); });
window.addEventListener('pageshow', event => { if (event.persisted) { snapshot = null; online = false; state = 'click'; paint(); } });
paint();
window.dispatchEvent(new CustomEvent('radar-voice-ready', { detail: null }));
