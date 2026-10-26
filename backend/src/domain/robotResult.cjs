const { AppError } = require("./errors.cjs");

function normalizeRobotResult(method, result, definition) {
  if (definition.resultFormat === "raw") {
    if (method === "GetHardwareConfig" && (!result || typeof result !== "object" || Array.isArray(result))) {
      throw new AppError("INVALID_ROBOT_RESPONSE", "Robot returned invalid hardware configuration", 502);
    }
    if (method === "add" && !Number.isFinite(result)) {
      throw new AppError("INVALID_ROBOT_RESPONSE", "Robot returned an invalid sum", 502);
    }
    return result;
  }
  if (!Array.isArray(result) || result.length < 2 || typeof result[0] !== "boolean") {
    throw new AppError("INVALID_ROBOT_RESPONSE", "Unexpected robot result for " + method, 502);
  }
  if (!result[0]) {
    const payload = result[1];
    let reason = typeof payload === "string" ? payload : payload?.error;
    if (definition.sensitive || typeof reason !== "string") reason = "Robot reported failure";
    const details = { reason: reason.slice(0, 512) };
    // Some failures carry facts the page needs, e.g. SetBusServoID's
    // code:"id_change_not_verified" + write_attempted. Copy only listed simple values.
    const robot = {};
    for (const key of definition.failureDetails || []) {
      const value = payload?.[key];
      if (value === null || ["string", "number", "boolean"].includes(typeof value)) robot[key] = typeof value === "string" ? value.slice(0, 128) : value;
    }
    if (Object.keys(robot).length) details.robot = robot;
    throw new AppError("ROBOT_REJECTED", "Robot rejected " + method, 422, details);
  }
  // Vendor aliases sometimes return a different third-element method name.
  return result[1];
}

module.exports = { normalizeRobotResult };
