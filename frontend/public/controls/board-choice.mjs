// Settings → Board connection: which motor controller board the robot uses (redesign 2026-11).
// FRONTEND ONLY for now: the Pi has no API to read or set the board yet, so the choice is
// kept in this browser (localStorage) and is never sent to the robot. When the Pi API exists,
// replace load/save here and read the board in use from the robot instead.
export const BOARD_CHOICE_KEY = 'rcsa.studio.board';

export const BOARD_MAKERS = [
  { id: 'hiwonder', label: 'Hiwonder' },
  { id: 'waveshare', label: 'Waveshare' }
];

// Facts below are read from the boards themselves (connectors, labels); check the maker's manual.
export const BOARDS = [
  { id: 'hiwonder-bus-servo-controller', maker: 'hiwonder', name: 'Serial Bus Servo Controller',
    image: '/imag/boards/hiwonder-bus-servo-controller.jpg', tags: ['USB', 'UART', 'Power switch'],
    note: 'Connect to the Pi by USB or UART (GND · TX · RX · 5V header).' },
  { id: 'hiwonder-rasadapter', maker: 'hiwonder', name: 'RasAdapter V5.3 Expansion Board',
    image: '/imag/boards/hiwonder-rasadapter.jpg', tags: ['Pi HAT · GPIO', 'I²C ports', 'Power switch'],
    note: 'Sits on the Pi’s 40-pin header, so the link is GPIO.' },
  { id: 'waveshare-bus-servo-adapter-a', maker: 'waveshare', name: 'Bus Servo Adapter (A)',
    image: '/imag/boards/waveshare-bus-servo-adapter-a.jpg', tags: ['USB-C', 'UART', 'DC 9–12.6 V'],
    note: 'Connect by USB-C or UART and set the board jumper to match: A = UART → servo, B = USB → servo.' }
];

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
