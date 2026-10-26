// Explicit manual integration test. Every method below is read-only.
const { createApplication } = require("../src/app.cjs");

async function main() {
  const app = createApplication();
  const robots = await app.robotService.discoverAndSaveRobots();
  const usable = robots.filter(robot => robot.status === "online");
  if (!usable.length) throw new Error("No unambiguous robot replied to discovery");
  for (const robot of usable) {
    console.log("Robot:", robot.model, robot.id, robot.ip);
    const health = await app.commandService.checkHealth(robot.id);
    const hardware = await app.commandService.sendCommand(robot.id, "GetHardwareConfig");
    const camera = await app.commandService.sendCommand(robot.id, "GetCameraStatus");
    console.log({
      reachable: health.reachable,
      servoCount: hardware.servo_count,
      busBackend: hardware.hardware?.bus?.backend,
      cameraOpen: camera.camera_open,
      previewActive: camera.preview_active
    });
  }
}

main().catch(error => {
  console.error(error.code || "SMOKE_TEST_FAILED", error.message);
  process.exitCode = 1;
});
