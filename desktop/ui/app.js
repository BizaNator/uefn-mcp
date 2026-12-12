// The settings window. Everything shown comes from the app's `get_state`; nothing here calls the network.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = id => document.getElementById(id);

const updateWords = (update, version) => ({
  checking: 'Checking for updates',
  current: `Version ${version}. Up to date`,
  ready: `Version ${version}. Update ${update.version || ''} is ready`,
  closing: `Update ${update.version || ''}: saving and closing UEFN`,
  installing: `Installing update ${update.version || ''}`,
  failed: `Version ${version}. The update check failed`,
}[update.state] || `Version ${version}`);

const clientWords = (client, version) => ({
  running: `Client ${version || ''} is running`,
  restarting: 'The client stopped and is starting again',
  stopped: 'The client is stopped',
  missing: 'The client is missing. Reinstall UEFNMCP',
}[client] || 'Client');

function render(state) {
  const view = state.view;
  const dot = ['ok', 'limited', 'paused', 'trouble', 'other_client'].includes(view.state) ? view.state : 'off';
  $('dot').className = 'dot ' + dot;
  $('words').textContent = view.words;
  $('signin-hint').hidden = view.signed_in;
  for (const input of document.querySelectorAll('[data-privacy]')) {
    input.checked = view[input.dataset.privacy];
    input.disabled = !view.signed_in;
  }
  const paused = view.paused_until !== null;
  $('pause-row').hidden = paused;
  $('resume-row').hidden = !paused;
  if (paused) $('paused-words').textContent = view.words;
  for (const button of document.querySelectorAll('[data-pause]')) button.disabled = !view.signed_in;
  $('auto-update').checked = state.settings.auto_update;
  $('channel').value = state.settings.channel;
  $('ship').checked = state.settings.ship;
  $('live-view').checked = state.settings.live_view;
  const live = state.live || {};
  const stopped = live.stopped_until && live.stopped_until > Date.now();
  $('live-row').hidden = !live.active && !stopped;
  if (live.active) {
    $('live-words').textContent = live.words || 'Live view is open';
    $('live-button').textContent = 'Stop';
    $('live-button').dataset.do = 'stop_live_view';
  } else if (stopped) {
    $('live-words').textContent = 'Live view was stopped here. It is allowed again at ' +
      new Date(live.stopped_until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    $('live-button').textContent = 'Allow again now';
    $('live-button').dataset.do = 'resume_live_view';
  }
  $('update-words').textContent = updateWords(state.update, state.app_version);
  $('check-update').hidden = state.update.state === 'off';
  $('check-update').disabled = ['checking', 'installing'].includes(state.update.state);
  $('check-update').textContent = state.update.state === 'ready' ? 'Install now' : 'Check for updates';
  countdown = state.countdown;
  drawCountdown();
  $('client-words').textContent = state.client_notice || (view.state === 'other_client' ? view.words : clientWords(view.client, state.client_version));
}

let countdown = null;
function drawCountdown() {
  $('countdown').hidden = !countdown;
  if (!countdown) return;
  const left = Math.max(0, Math.ceil((countdown.deadline_ms - Date.now()) / 1000));
  $('countdown-words').textContent = left ? `UEFNMCP updates in ${left} seconds` : 'Checking whether UEFN can close safely';
  $('delay-update').hidden = !countdown.delays_left || !left;
}
setInterval(drawCountdown, 500);

const call = (command, args) => invoke(command, args).then(state => { if (state) render(state); }).catch(() => invoke('get_state').then(render));

for (const input of document.querySelectorAll('[data-privacy]')) {
  input.addEventListener('change', () => call('set_privacy', { field: input.dataset.privacy, value: input.checked }));
}
for (const button of document.querySelectorAll('[data-pause]')) {
  button.addEventListener('click', () => call('set_privacy', { field: 'paused_until', value: Number(button.dataset.pause) }));
}
$('resume').addEventListener('click', () => call('set_privacy', { field: 'paused_until', value: null }));
$('auto-update').addEventListener('change', event => call('set_auto_update', { on: event.target.checked }));
$('ship').addEventListener('change', event => call('set_ship', { on: event.target.checked }));
$('live-view').addEventListener('change', event => call('set_live_view', { on: event.target.checked }));
$('live-button').addEventListener('click', event => call(event.target.dataset.do));
$('channel').addEventListener('change', event => call('set_channel', { channel: event.target.value }));
$('check-update').addEventListener('click', () => call('check_update'));
$('delay-update').addEventListener('click', () => call('delay_update'));
$('restart-client').addEventListener('click', () => call('restart_client'));
for (const button of document.querySelectorAll('[data-open]')) {
  button.addEventListener('click', () => invoke(button.dataset.open === 'chat' ? 'open_chat' : 'open_portal', { place: button.dataset.open }));
}

listen('state', event => render(event.payload));
invoke('get_state').then(render);
