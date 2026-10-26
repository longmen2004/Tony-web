// Pi <-> servo drive board connection (board_channel.py).
// Pi contract: pi_pc_movement/BOARD_COMMUNICATION_API.md.
// Saving only changes config/robot.yaml. The running programs keep their open
// connection until TonyPi and the joystick service are restarted.
module.exports = {
  GetBoardCommunication: {
    category: "config",
    parameters: [],
    resultFormat: "vendor-array",
    notes: "Returns active (in use by the running program) and configured (saved) channel, transport, port, baudrate (UART 9600; null for USB HID), device_present and restart_required. connection_verified is false: device presence is not a board response."
  },
  SetBoardCommunication: {
    category: "config",
    parameters: ["channel"],
    resultFormat: "vendor-array",
    notes: "Saves usb or gpio for the next program restart. Rejected while moving or while a mode is loaded. Does not switch the open connection."
  }
};
