// Shared offline/demo banner. It never sends robot commands.
import { icon } from '../ui-core.mjs';
import { ready } from './view-helpers.mjs';

export function connectionNotice(state) { return !ready(state) ? `<div class="connection-notice">${icon('network')}<div>
        <strong>Your workspace is ready.</strong>
        <span>Connect a robot to bring it to life.</span>
        </div>
        <button class="text-button" data-op="connect">Find robot ↗</button>
        </div>` : state.demo ? `<div class="demo-notice">${icon('eye')}<span>You’re exploring a demo. No commands reach a physical robot.</span>
        <button class="text-button" data-op="connect">Connect yours ↗</button>
        </div>` : ''; }
