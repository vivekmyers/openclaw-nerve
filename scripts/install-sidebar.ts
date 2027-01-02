import { info } from './lib/banner.js';
import { installSidebar } from './lib/openclaw-sidebar.js';

if (installSidebar()) {
  info('Allow the Control UI origin in NERVE_FRAME_ANCESTORS on the Nerve host, then restart Nerve. See integrations/openclaw-plugin/README.md.');
} else {
  process.exitCode = 1;
}
