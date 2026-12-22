const commands = {
  ...require("./motion.cjs"),
  ...require("./pcMovement.cjs"),
  ...require("./servos.cjs"),
  ...require("./modes.cjs"),
  ...require("./camera.cjs"),
  ...require("./imu.cjs"),
  ...require("./vision.cjs"),
  ...require("./config.cjs"),
  ...require("./board.cjs"),
  ...require("./servoStatus.cjs"),
  ...require("./servoWorkspace.cjs"),
  ...require("./actionTiming.cjs"),
  ...require("./ai.cjs"),
  ...require("./system.cjs"),
  ...require("./actionDesigner.cjs"),
  ...require("./jointCalibration.cjs"),
  ...require("./standPitchCalibration.cjs")
};

for (const [method, definition] of Object.entries(commands)) {
  definition.readOnly = /^(Get|Have)/.test(method) || ["echo", "add", "NetWorkTest", "ListUserActions"].includes(method);
}

module.exports = commands;
