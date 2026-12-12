// The bar at the top of the screen while this PC's screen is being watched.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const show = live => { document.getElementById('words').textContent = live.words || 'Live view is open'; };
document.getElementById('stop').addEventListener('click', () => invoke('stop_live_view'));
listen('live', event => show(event.payload));
invoke('get_live').then(show).catch(() => {});
