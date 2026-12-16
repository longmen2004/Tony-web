# Robot command catalog

The fourteen CommonJS catalog files describe all 89 registered robot API methods.
`index.cjs` combines them and adds a `readOnly` flag for routing and error handling.
Loading a catalog only loads data; it never contacts a robot.

| File | Commands |
| --- | ---: |
| motion.cjs | 10 |
| pcMovement.cjs | 10 |
| servos.cjs | 12 |
| modes.cjs | 7 |
| camera.cjs | 6 |
| imu.cjs | 9 |
| vision.cjs | 7 |
| config.cjs | 3 |
| board.cjs | 2 |
| servoStatus.cjs | 3 |
| servoWorkspace.cjs | 5 |
| actionTiming.cjs | 3 |
| ai.cjs | 4 |
| system.cjs | 3 |
| actionDesigner.cjs | 10 |

`actionDesigner.cjs` is the Pose Designer V1 contract (web side only; the Pi methods are
expected, not yet inspected). Action names only, frames `{duration_ms, servos}`, play once.

`motion.cjs` includes the Mode 1 recovery approval requests `GetRecoveryStatus`,
`ApproveRecovery` and `DeclineRecovery` (Pi contract: `pi_pc_movement/MODE1_RECOVERY_APPROVAL.md`).

Fields:

- `category`: command group.
- `parameters`: names in positional JSON-RPC order; `...` indicates a flat variadic tail.
- `resultFormat`: `raw` for echo, add and GetHardwareConfig; `vendor-array` otherwise.
- `defaults`: values for optional trailing arguments, applied by validation.
- `exampleParams`: exact command tokens or sample arguments; never executed automatically.
- `timeoutMs`: minimum RPC deadline for slower commands.
- `unsupportedBackends`: hardware backends that cannot perform the operation.
- `routeOnly`: the generic `/commands` route refuses the method (`USE_DEDICATED_ROUTE`); it is sent only by the named route, which adds its own checks.
- `failureDetails`: simple fields copied from a failed reply into `details.robot` (e.g. SetBusServoID `code`, `write_attempted`).
- `sensitive`: marks API-key requests and responses; they must not be logged.
- `readOnly`: added by the combined index; identifies queries rather than control operations.
- `notes`: behavior and limitations of the inspected robot implementation.

Validation is implemented in `../validateCommand.cjs`. The service performs hardware
preflight and uses the metadata to interpret results, choose deadlines, and check
unsupported methods. `sensitive` also prevents upstream failure text from exposing
API keys. Successful key retrieval still returns a sensitive payload through the
local HTTP API with no-store caching. The gateway has no user-login mechanism.

Examples of positional arrays:

```js
["angularReadback"]                 // GetBusServosPulse
[1, 2]                              // HoldBusServoIDs: two separate IDs
[500, 2, 1, 500, 2, 600]             // SetBusServoPulse: duration, count, pairs
[5, [0.5, 0.5]]                      // SetPoint: mode and normalized coordinates
["gyro", 200]                        // StartIMUCalibration
```

Vendor results begin with a boolean and payload; the third method-name element is
optional and sometimes uses an alias. HTTP success does not imply vendor success.
The service converts a false first element into an application error.

Source: inspected `/home/pi/TonyPi/RPCServer.py`, SHA-256:
`a2336edc25fbc44acb5543e83b9355d0d3166f8b5b91d6b21aea9d003d47b14f`.
The normalized point contract was also checked against `hiwonder/common.py` on the Pi.
See the main backend README for runtime use, restrictions, HTTP endpoints, and tests.
