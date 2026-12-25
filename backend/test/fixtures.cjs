const robot = { id: "TEST_ROBOT_001", model: "RCSABOTPRO", version: "2.0", ip: "192.168.0.205" };
const hardware = {
  servo_count: 16,
  hardware: { bus: { backend: "bus_servo_controller" }, imu: { backend: "mpu6050_i2c" } },
  servos: { 1: { limit_min: 150, limit_max: 850 } }
};
// One contract example per method, taken from the inspected robot API.
const validParams = {
  RunAction: ["stand_slow", 1], RunActionFrom: ["ActionGroups", "stand_slow", 1],
  StopActionGroup: ["stopActionGroup"], StandUp: [], StandLegsOnly: [2000], SingAndDance: [0],
  SetAutoStandUp: [false], GetAutoStandUpStatus: [], SetCarryMode: [true], GetCarryModeStatus: [],
  GetRecoveryStatus: [], ApproveRecovery: ["0123456789abcdef0123456789abcdef"], DeclineRecovery: ["0123456789abcdef0123456789abcdef"],
  StartPCMovement: ["forward", "normal", "test-token-1"], RenewPCMovement: ["test-token-1"],
  StopPCMovement: ["test-token-1"], GetPCMovementStatus: [],
  PrepareContinuousMovement: [], IdleContinuousMovement: [],
  KeepMoving: ["forward", 0.5], KeepForward: [0.5], KeepBackward: [0.4],
  KeepMoveLeft: [0.8], KeepMoveRight: [0.8], KeepTurnLeft: [0.8], KeepTurnRight: [0.8],
  StopMovement: [], GetContinuousMovementStatus: [],
  RunActionWithSpeed: ["back_one_step", 1.35, 1, "ActionGroups"], GetMovementTiming: [],
  SetMovementTiming: [{ slow: 2, normal: 1, fast: 0.85 }], GetHeadCalibration: [],
  SetHeadCalibration: [933, 1457], CenterHead: [500],
  SetPWMServo: [500, 1, 1, 1500], set_pwm_servo: [500, 1, 2, 1500],
  SetBusServoPulse: [500, 1, 1, 500], GetBusServosPulse: ["angularReadback"],
  UnloadBusServo: ["servoPowerDown"], UnloadBusServoIDs: [1, 2],
  HoldBusServoIDs: [1], LoadBusServo: ["servoPowerUp"], StopBusServo: ["stopAction"],
  SetBusServoDeviation: [1, 0], GetBusServosDeviation: ["readDeviation"],
  SaveBusServosDeviation: ["downloadDeviation"],
  LoadFunc: [5], UnloadFunc: [], StartFunc: [], StopFunc: [], FinishFunc: [],
  Heartbeat: [], GetRunningFunc: [], GetModeSession: [], StartJoystickMode: [], StopJoystickMode: [],
  GetJoystickCustomActions: [], SetJoystickCustomAction: ["SELECT+CROSS", "chest"],
  SetJoystickCustomActions: [{ "SELECT+CROSS": "chest", "SELECT+CIRCLE": "" }],
  GetCameraStreamUrl: [], GetCameraConfig: [], SetCameraConfig: [{ backend: "usb", usb_device: "auto" }],
  GetCameraStatus: [], StartCameraPreview: [], StopCameraPreview: [],
  GetIMUCalibrationSettings: [], GetIMUCalibration: [], GetIMUData: [], StartIMUCalibration: ["gyro", 200],
  CaptureIMUCalibrationPose: ["test-job", "x_pos"], GetIMUCalibrationStatus: [null],
  SaveIMUCalibration: ["test-job"], CancelIMUCalibration: ["test-job"], ResetIMUCalibration: [],
  SetLABValue: [{ color: "red", min: [0, 10, 20], max: [255, 200, 220] }],
  GetLABValue: [], SaveLABValue: [""], HaveLABAdjust: [],
  SetPoint: [5, [0.5, 0.5]], SetThreshold: [5, 0.3], GetRGBValue: [5],
  GetHardwareConfig: [], GetServoCount: [], SetServoCount: [16],
  GetBoardCommunication: [], SetBoardCommunication: ["gpio"],
  GetServoBoardConfig: [], TestServoBoardConnection: ["hiwonder-bus-servo-controller", "usb"],
  SetServoBoardConfig: [{ board: "hiwonder-bus-servo-controller", transport: "usb" }],
  GetBusServosStatus: [[1, 2, 17]], GetSingleBusServoStatus: [true], SetBusServoID: [17, 18, true],
  // Servo Workspace (route-only; see domain/commands/servoWorkspace.cjs).
  GetServoWorkspaceStatus: [], SetServoPulses: [[{ id: 2, pulse: 450 }, { id: 3, pulse: 550 }], 1000],
  ReleaseServoTorque: [[1, 2]], ResetServoPose: [], MoveToAssemblyPose: [1500],
  ActionForDuration: ["go_forward", 1.5], GetJoystickMovementTiming: [], SetJoystickActionDuration: ["go_forward", 1.5],
  SetAPIKey: ["test-placeholder"], SetLLMKey: ["test-placeholder"],
  SetVLLMKey: ["test-placeholder"], GetAPIKey: [],
  NetWorkTest: [], echo: ["hello"], add: [10, 20],
  // Pose Designer V1 (web-side contract; see domain/commands/actionDesigner.cjs).
  GetActionDesignerConfig: [], PreviewPose: [{ duration_ms: 500, servos: { 1: 500, 2: 388 } }],
  SaveUserAction: ["my_first_action", [{ duration_ms: 500, servos: { 1: 500, 2: 388 } }], false],
  ListUserActions: [], GetUserAction: ["my_first_action"], RenameUserAction: ["my_first_action", "wave_v2"],
  DeleteUserAction: ["my_first_action"], PlayUserAction: ["my_first_action", 1],
  StopUserAction: [], StopUserActionAndStand: [],
  // Joint Calibration wizard (Settings -> Joint Calibration).
  StartJointCalibration: [], PreviewJointPulse: ["left_ankle_roll", 500], SaveJointReference: ["left_ankle_roll", 500],
  TestJointDirection: ["left_ankle_roll", 10], SaveJointDirection: ["left_ankle_roll", 1], FinishJointCalibration: [true, 3000],
  StartStandPitchCalibration: [], MeasureStandPitch: [], PreviewStandPitchCorrection: [3000],
  SaveStandPitchCalibration: [], CancelStandPitchCalibration: []
};

module.exports = { robot, hardware, validParams };
