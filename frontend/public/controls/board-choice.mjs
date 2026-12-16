// Settings → Board connection: which motor controller board the robot uses (redesign 2026-11).
// Static descriptions are the offline/demo fallback. A connected robot is authoritative:
// GetServoBoardConfig returns the same ids plus the transports and derived serial settings
// its installed drivers actually support.
export const BOARD_CHOICE_KEY = 'rcsa.studio.board';

export const BOARD_MAKERS = [
  { id: 'hiwonder', label: 'Hiwonder' },
  { id: 'waveshare', label: 'Waveshare' }
];

// Facts below are read from the boards themselves (connectors, labels); check the maker's manual.
export const BOARDS = [
  { id: 'hiwonder-bus-servo-controller', maker: 'hiwonder', name: 'Serial Bus Servo Controller',
    image: '/imag/boards/hiwonder-bus-servo-controller.jpg', tags: ['USB', 'UART', 'Power switch'],
    note: 'Connect to the Pi by USB or UART (GND · TX · RX · 5V header).', driver_available: true,
    transports: [
      { id: 'usb', label: 'USB', port: '/dev/hiwonder-bus', baudrate: null, protocol: 'hiwonder_bus_servo_controller' },
      { id: 'gpio', label: 'GPIO UART', port: '/dev/ttyAMA0', baudrate: 9600, protocol: 'hiwonder_bus_servo_controller_55_55' }
    ] },
  { id: 'hiwonder-rasadapter', maker: 'hiwonder', name: 'RasAdapter V5.3 Expansion Board',
    image: '/imag/boards/hiwonder-rasadapter.jpg', tags: ['Pi HAT · GPIO', 'I²C ports', 'Power switch'],
    note: 'Sits on the Pi’s 40-pin header, so the link is GPIO UART.', driver_available: true,
    transports: [{ id: 'gpio', label: 'Pi GPIO UART', port: '/dev/ttyAMA0', baudrate: 1000000, protocol: 'hiwonder_ros_controller_aa55_crc8' }] },
  { id: 'waveshare-bus-servo-adapter-a', maker: 'waveshare', name: 'Bus Servo Adapter (A)',
    image: '/imag/boards/waveshare-bus-servo-adapter-a.jpg', tags: ['USB-C', 'UART', 'DC 9–12.6 V'],
    note: 'Driver is held until the connected ST/SCS/STS servo family is confirmed.', driver_available: false,
    transports: [
      { id: 'usb', label: 'USB', port: null, baudrate: null, protocol: 'waveshare_stservo_unconfirmed' },
      { id: 'gpio', label: 'GPIO UART', port: '/dev/ttyAMA0', baudrate: null, protocol: 'waveshare_stservo_unconfirmed' }
    ] }
];

export function boardCatalog(data) {
  const remote = data?.capabilities?.boards;
  if (!Array.isArray(remote) || !remote.length) return BOARDS;
  return BOARDS.map(local => {
    const item = remote.find(board => board?.id === local.id);
    return item ? { ...local, ...item, transports: Array.isArray(item.transports) ? item.transports : local.transports } : local;
  });
}
export function boardDraft(state) {
  const configured = state?.board?.data?.configured || {};
  const draft = state?.board?.draft || {};
  return { board: draft.board || configured.board || state?.boardChoice?.saved || BOARDS[0].id,
    transport: draft.transport || configured.transport || configured.channel || null };
}
export function boardProfile(state) { const d = boardDraft(state); return boardCatalog(state?.board?.data).find(board => board.id === d.board) || null; }
export function boardTransport(state) {
  const profile = boardProfile(state), draft = boardDraft(state);
  return profile?.transports?.find(item => item.id === draft.transport) || profile?.transports?.[0] || null;
}

export const isBoard = id => BOARDS.some(board => board.id === id);
export function freshBoardChoice(saved = null) { return { saved: isBoard(saved) ? saved : null, draft: null }; }
export function loadBoardChoice(storage = globalThis.localStorage) {
  try { return freshBoardChoice(storage?.getItem(BOARD_CHOICE_KEY)); } catch { return freshBoardChoice(); }
}
export function pickBoard(choice, id) {
  if (!isBoard(id)) return choice;
  return { ...choice, draft: id === choice.saved ? null : id };
}
export function selectedBoard(choice) { return choice.draft || choice.saved; }
// Returns the new state; writes only a known board id.
export function saveBoardChoice(choice, storage = globalThis.localStorage) {
  if (!choice.draft) return choice;
  try { storage?.setItem(BOARD_CHOICE_KEY, choice.draft); } catch { /* storage unavailable: kept for this tab only */ }
  return { saved: choice.draft, draft: null };
}
