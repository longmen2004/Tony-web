# RCSA Bot Studio frontend

The backend serves this plain JavaScript app. No frontend install or build step is required. Run `npm start` from the project root and open http://127.0.0.1:3000. Use `$env:PORT = '3001'` first if port 3000 is occupied.

| View | Path |
| --- | --- |
| Overview | `/` |
| Robot control | `/control` |
| Actions & dance | `/actions` |
| Camera & vision | `/vision` |
| Status | `/status`, `/status/set-id`, `/status/servo-count` |
| Settings → General | `/settings` |
| Settings → IMU Calibration | `/settings/imu-calibration` (old `/sensors` redirects here) |

`index.html` provides the shared shell. `app.js` handles routing, connection state and commands. `views.mjs` is a small registry importing the six layouts from `public/pages/`. Status (`pages/status.mjs`) has three tabs: positions diagram (`components/servo-diagram.mjs`, polling in `controls/servo-status.mjs`), Set ID (`controls/servo-setup.mjs`) and servo count. Settings has two tabs; the IMU Calibration tab is built by `components/imu-calibration.mjs`. Reusable HTML lives in `public/components/` and `public/shared/`. `ui-core.mjs` contains protocol and display utilities; `demo.mjs` provides explicitly simulated operation. `tokens.css` and `Style.css` define the theme. `robot-studio.svg` is a static reference illustration, not live pose feedback.

Read [BEGINNER_GUIDE.md](BEGINNER_GUIDE.md) for a file map, explanation of modules, and your first editing exercise. Page modules only build HTML. Robot operations are in `app.js`, and Control-page operations are in `controls/` (mode selection and Start/Stop in `mode-controller.mjs`, held movement in `held-movement.mjs`, head arrows in `head-control.mjs`).

Explore demo mode to test without operating hardware. In live mode, explicitly connect a robot before using controls. The site can send movement and configuration commands when its controls are activated.

See [the project README](../README.md) for operation and tests, and [API support](../API_SUPPORT.md) for implemented methods and hardware limitations. Refresh after frontend edits; restart after backend route changes.
