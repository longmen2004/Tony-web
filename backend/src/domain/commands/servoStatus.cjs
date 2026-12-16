// Servo status and isolated-servo ID setup installed on the Pi (servo_status.py).
// Pi contract: pi_pc_movement/SERVO_STATUS_API.md.
//
// These three methods are `routeOnly`: the generic /commands route refuses them.
// The browser must use POST /api/robots/:id/servo-status (batched, non-overlapping
// position reads) or /servo-setup (USB + isolation checks before the Pi is asked).
// IDs here are physical bus IDs 0..253, independent of the configured servo count.

// Bus servo IDs accepted by the Pi. 254 is the broadcast ID and is never allowed.
const BUS_ID = { min: 0, max: 253 };
// GetBusServosStatus accepts 1..32 unique IDs per request.
const MAX_IDS_PER_READ = 32;

module.exports = {
  GetBusServosStatus: {
    category: "servo-status",
    parameters: ["servo_ids"],
    resultFormat: "vendor-array",
    timeoutMs: 8000,
    routeOnly: "servo-status",
    notes: "Measured positions for 1-32 known IDs, read one after another. Each ID has its own responding/error. A 3-second batch budget skips the remaining IDs (error starts with batch_deadline_exceeded). Requires no running mode or motion."
  },
  GetSingleBusServoStatus: {
    category: "servo-status",
    parameters: ["single_servo_connected"],
    resultFormat: "vendor-array",
    timeoutMs: 8000,
    routeOnly: "servo-setup",
    notes: "USB or UART/GPIO. Unaddressed diagnostic: use ONLY with exactly one bus servo physically connected (pass true). Returns id, position, temperature, voltage, offset and limits."
  },
  SetBusServoID: {
    category: "servo-status",
    parameters: ["old_id", "new_id", "single_servo_connected"],
    resultFormat: "vendor-array",
    timeoutMs: 20000,
    routeOnly: "servo-setup",
    // Kept from a failed reply so an uncertain write can be told apart from a refusal.
    failureDetails: ["code", "write_attempted", "verified", "observed_id"],
    notes: "USB or UART/GPIO, one physically connected servo. The Pi re-reads the current ID first and preserves the other settings. code id_change_not_verified means the write may have happened: never repeat it, read the status first."
  }
};

Object.defineProperty(module.exports, "SERVO_STATUS_RULES", {
  value: { busId: BUS_ID, maxIdsPerRead: MAX_IDS_PER_READ },
  enumerable: false
});
