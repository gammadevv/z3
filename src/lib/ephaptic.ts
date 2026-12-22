import { connect } from '@ephaptic/client';

import type { Routes } from '../../electron/main';
import { isMobile } from './platform';

// Mobile uses Capacitor services. Desktop keeps its Electron IPC transport.
export const client: Routes = isMobile
    ? (await import('./android/client')).androidClient
    : connect();
