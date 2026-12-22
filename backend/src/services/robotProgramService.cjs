const { execFile } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const { AppError } = require('../domain/errors.cjs');

// Fixed commands only. Neither browser requests nor discovery can supply shell text.
const remoteCommands = {
  pauseGamepad: 'sudo -n systemctl stop joystick.service',
  startGamepad: 'sudo -n systemctl start joystick.service',
  restart: 'sudo -n systemctl stop joystick.service && sudo -n systemctl restart tonypi.service',
  // Whole-system reboot (Control page "Reboot system", only after the user confirms).
  // The reboot is scheduled 2 s later so this SSH command can answer before the link drops.
  reboot: 'sudo -n systemctl stop joystick.service; sudo -n systemd-run --on-active=2 systemctl reboot',
  status: "python3 -c 'import json,pathlib,subprocess; active=lambda name: subprocess.run([\"systemctl\",\"is-active\",name],capture_output=True,text=True).stdout.strip(); p=pathlib.Path(\"/sys/class/input/js0/device/name\"); print(json.dumps({\"program\":active(\"tonypi.service\"),\"gamepadService\":active(\"joystick.service\"),\"gamepadConnected\":pathlib.Path(\"/dev/input/js0\").exists(),\"gamepadName\":p.read_text().strip() if p.exists() else None}))'"
};

function createRobotProgramService({ config, repository, execute = execFile, keyExists = (execute === execFile ? fs.existsSync : () => true) }) {
  async function run(robotId, action) {
    const robot = repository.requireRobot(robotId);
    if (!Object.hasOwn(remoteCommands, action)) throw new AppError('INVALID_PARAMS', 'Unsupported program action.');
    if (!config.sshKeyPath || !keyExists(config.sshKeyPath) || !net.isIPv4(robot.ip) || robot.ip !== config.sshRobotAddress) {
      throw new AppError('PROGRAM_CONTROL_UNAVAILABLE', 'Program control is not configured for this robot.', 501);
    }
    const args = ['-i', config.sshKeyPath, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5',
      `${config.sshUser}@${robot.ip}`, remoteCommands[action]];
    const output = await new Promise((resolve, reject) => {
      execute('ssh', args, { timeout: 25000, maxBuffer: 32768, windowsHide: true }, (error, stdout) => {
        if (error) reject(new AppError('PROGRAM_CONTROL_FAILED', 'Robot service request could not be confirmed. Check SSH access and the robot program.', 502));
        else resolve(stdout.trim());
      });
    });
    if (action === 'status') {
      try { return JSON.parse(output); }
      catch { throw new AppError('INVALID_ROBOT_RESPONSE', 'Robot returned an invalid program status.', 502); }
    }
    return { accepted: true, action };
  }
  return { run };
}

module.exports = { createRobotProgramService };
